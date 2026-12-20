#!/usr/bin/env python3
"""Run a packaged process against a disposable database with an in-memory diagnostic window.

Use scripts/dev-postgres.sh with python3 scripts/diagnostic-profile.py server --max-age-ms N --max-bytes B
or select worker or once. Type summary or records on stdin. EOF stops a long run. The child owns
stdout. Reports go to stderr, and once returns the retained records and summary at exit.
"""
import argparse
from collections import Counter, deque
from dataclasses import dataclass
import heapq
import json
import os
from pathlib import Path
import queue
import secrets
import select
import signal
import subprocess
import sys
import threading
import time
from urllib.parse import urlsplit
import weakref


ROOT = Path(__file__).resolve().parents[1]
PACKAGE = ROOT / "target/release-package"
PRIORITIES = ("debug", "routine", "refusal", "failure", "warning", "error")
BUCKETS = 8


@dataclass
class Record:
    sequence: int
    expires: int
    line: bytes


def classify(event, counts):
    """Classify only the event and its current span. A parent can occur on many lines."""
    level = event["level"]
    fields = event["fields"]
    span = event.get("span", {})
    elapsed = span.get("elapsed_us") if fields.get("message") == "close" else fields.get("elapsed_us")
    if elapsed is not None:
        counts["timed"] += 1
        counts["elapsed_us"] += elapsed
        counts["max_elapsed_us"] = max(counts["max_elapsed_us"], elapsed)
    if fields.get("message") == "close" and span.get("name", "").endswith("_claim"):
        counts["completion_retries"] += max(0, span.get("attempt", 1) - 1)
    status = span.get("status", 0)
    failed = (status >= 500 or span.get("sql_state") or level == "ERROR"
              or span.get("outcome") in {"unavailable", "settled_failed", "contended", "stale_fence"}
              or span.get("observation") in {"pre_dispatch_refusal", "outcome_unknown", "rejected", "not_submitted"}
              or fields.get("sql_state"))
    if failed or status >= 400:
        counts["failures"] += 1
    if level == "ERROR":
        return "error"
    if level == "WARN":
        counts["warnings"] += 1
        return "warning"
    if failed or span.get("attempt", 1) > 1:
        return "failure"
    if status >= 400:
        return "refusal"
    return "debug" if level == "DEBUG" else "routine"


class Window:
    """The byte limit counts complete UTF-8 lines, with the newline. Age starts on receipt."""

    def __init__(self, max_bytes, age_ms):
        self.limit = max_bytes
        self.age = age_ms * 1_000_000
        self.width = (self.age + BUCKETS - 1) // BUCKETS
        self.buckets = deque()
        self.rows = {name: deque() for name in PRIORITIES}
        self.used = 0
        self.sequence = 0
        self.pressure_until = 0

    def counts(self, now):
        if not self.buckets or self.buckets[-1][0] + self.width <= now:
            self.buckets.append((now, Counter()))
        return self.buckets[-1][1]

    def expire(self, now):
        # Expire a whole aggregate at the deadline of its first observation.
        while self.buckets and self.buckets[0][0] + self.age <= now:
            self.buckets.popleft()
        for rows in self.rows.values():
            while rows and rows[0].expires <= now:
                self.used -= len(rows.popleft().line)
        if self.pressure_until and self.pressure_until <= now:
            self.pressure_until = 0
            self.counts(now)["recoveries"] += 1

    def timeout(self, now):
        deadlines = [rows[0].expires for rows in self.rows.values() if rows]
        if self.pressure_until:
            deadlines.append(self.pressure_until)
        if self.buckets:
            deadlines.append(self.buckets[0][0] + self.age)
        return max(0, min(deadlines) - now) / 1e9 if deadlines else None

    def accept(self, line, now, skipped):
        self.expire(now)
        counts = self.counts(now)
        size = len(line) + skipped
        counts["records"] += 1
        counts["bytes"] += size
        counts["max_record_bytes"] = max(counts["max_record_bytes"], size)
        if skipped:
            counts["oversize"] += 1
            self.drop("oversize", counts, now)
            return
        try:
            event = json.loads(line)
            if not event["target"].startswith("storyos"):
                raise ValueError
            priority = classify(event, counts)
        except (ValueError, KeyError, TypeError, AttributeError):
            counts["invalid"] += 1
            counts["dropped"] += 1
            return
        if len(line) > self.limit:
            counts["oversize"] += 1
            self.drop(priority, counts, now)
            return
        self.sequence += 1
        self.rows[priority].append(Record(self.sequence, now + self.age, line))
        self.used += len(line)
        for name, rows in self.rows.items():
            while self.used > self.limit and rows:
                self.used -= len(rows.popleft().line)
                self.drop(name, counts, now)
            if self.used <= self.limit:
                break

    def drop(self, priority, counts, now):
        counts["dropped"] += 1
        counts["dropped_" + priority] += 1
        self.pressure_until = now + self.age

    def snapshot(self, now, include_records):
        self.expire(now)
        totals = Counter()
        buckets = []
        for start, counts in self.buckets:
            for key, value in counts.items():
                if key.startswith("max_"):
                    totals[key] = max(totals[key], value)
                else:
                    totals[key] += value
            duration = min(now - start, self.width)
            buckets.append(dict(counts, age_ms=(now - start) // 1_000_000,
                                records_per_second=round(counts["records"] * 1e9 / duration, 2) if duration else None))
        summary = dict(kind="diagnostic_summary", retained_bytes=self.used,
                       retained_records=sum(map(len, self.rows.values())),
                       pressure=bool(self.pressure_until), totals=totals, buckets=buckets)
        # A slow report must not keep an evicted line alive.
        ordered = heapq.merge(*self.rows.values(), key=lambda row: row.sequence)
        return ([weakref.ref(row) for row in ordered] if include_records else []), summary


def write_all(data):
    remaining = memoryview(data)
    while remaining:
        remaining = remaining[os.write(2, remaining):]


class Reports:
    """One optional writer. A full or closed report destination cannot stop the stderr reader."""

    def __init__(self):
        self.requests = queue.Queue(maxsize=1)
        self.failed = threading.Event()
        self.slow = False
        self.done = threading.Event()
        threading.Thread(target=self.write, daemon=True).start()

    def send(self, window, records):
        now = time.monotonic_ns()
        window.expire(now)
        if self.failed.is_set():
            self.failed.clear()
            window.counts(now)["report_errors"] += 1
        if self.requests.full():
            window.counts(now)["reports_dropped"] += 1
            self.slow = True
            return
        if self.slow:
            self.slow = False
            window.counts(now)["report_recoveries"] += 1
        self.done.clear()
        self.requests.put_nowait(window.snapshot(now, records))

    def write(self):
        while True:
            try:
                self.report(*self.requests.get())
            except OSError:
                self.failed.set()
            self.done.set()

    @staticmethod
    def report(rows, summary):
        for ref in rows:
            row = ref()
            if row is None or row.expires <= time.monotonic_ns():
                summary["skipped"] = summary.get("skipped", 0) + 1
            else:
                write_all(row.line)
        write_all((json.dumps(summary, separators=(",", ":")) + "\n").encode())


def run(child, window, once):
    reports = Reports()
    inputs = [child.stderr] if once else [child.stderr, sys.stdin]
    pending = b""
    skipped = 0
    command = b""
    while True:
        now = time.monotonic_ns()
        window.expire(now)
        ready, _, _ = select.select(inputs, [], [], window.timeout(now))
        if child.stderr in ready:
            chunk = os.read(child.stderr.fileno(), 65536)
            if not chunk:
                if once:
                    reports.send(window, True)
                    reports.done.wait(timeout=1)
                return child.wait()
            *lines, pending = (pending + chunk).split(b"\n")
            for line in lines:
                window.accept(line + b"\n", time.monotonic_ns(), skipped)
                skipped = 0
            if skipped or len(pending) > window.limit:
                skipped += len(pending)
                pending = b""
        if sys.stdin in ready:
            chunk = os.read(0, 4096)
            if not chunk:
                return 0
            *commands, command = (command + chunk).split(b"\n")
            command = command[:32]
            for request in commands:
                if request in (b"summary", b"records"):
                    reports.send(window, request == b"records")


def positive(value):
    number = int(value)
    if number <= 0:
        raise argparse.ArgumentTypeError("use a positive integer")
    return number


def stop(_signal, _frame):
    raise KeyboardInterrupt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["server", "worker", "once"])
    parser.add_argument("--max-age-ms", required=True, type=positive)
    parser.add_argument("--max-bytes", required=True, type=positive)
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()
    url = os.environ.get("STORYOS_TEST_DATABASE_URL", "")
    if urlsplit(url).hostname != "127.0.0.1" or not os.environ.get("STORYOS_TEST_POSTGRES_CONTAINER"):
        parser.error("run with scripts/dev-postgres.sh on a disposable database")
    env = {key: value for key, value in os.environ.items() if not key.startswith("STORYOS_")}
    env.update(STORYOS_DATABASE_URL=url, STORYOS_WORKER="0", STORYOS_MODEL_DESTINATION="host_fake",
               STORYOS_LOG="debug" if args.debug else "info", STORYOS_CHALLENGE_SECRET=secrets.token_hex(32),
               STORYOS_BOOTSTRAP_SESSIONS=json.dumps({"session-a": "018f0000-0000-7001-8000-000000000001"}))
    if args.mode == "server":
        command = [PACKAGE / "storyos-server", "--bind", "127.0.0.1:0", "--web-root", PACKAGE / "web"]
    else:
        command = [PACKAGE / "storyos-worker"]
        if args.mode == "once":
            command.append("--once")
    signal.signal(signal.SIGTERM, stop)
    with subprocess.Popen(command, env=env, cwd=ROOT, stdin=subprocess.DEVNULL, stderr=subprocess.PIPE) as child:
        try:
            return run(child, Window(args.max_bytes, args.max_age_ms), args.mode == "once")
        except KeyboardInterrupt:
            return 130
        finally:
            if child.poll() is None:
                child.terminate()


if __name__ == "__main__":
    sys.exit(main())
