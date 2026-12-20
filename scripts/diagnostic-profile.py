#!/usr/bin/env python3
"""Run a packaged process against a disposable database with an in-memory diagnostic window.

Use scripts/dev-postgres.sh with python3 scripts/diagnostic-profile.py server --max-age-ms N --max-bytes B
or select worker or once. Type summary or records on stdin. EOF stops a long run. The child owns
stdout. Reports go to stderr. A failed child or a one-pass Worker gives a final report.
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
# Bound the parser independently of the number of bytes that the operator keeps.
INPUT_LIMIT = 65536
# A command records its result kind on success and a reason code on a zero-authority result.
ROUTINE_COMMANDS = {
    "admitted", "replayed", "authoritative_applied", "proposal_revised",
    "proposal_closure_changed", "proposal_operations_resolved", "no_effect",
    "already_cancelled", "already_current", "already_deleted", "already_paused", "already_removed",
    "closure_not_open", "steering_retained", "terminal_supersession", "unsupported_cause",
    "unchanged", "availability_unchanged", "content_unchanged", "text_unchanged", "title_unchanged",
}


@dataclass
class Record:
    sequence: int
    expires: int
    line: bytes


def classify(event, counts):
    """Classify only the event and its current span. A parent can occur on many lines."""
    level = event["level"]
    fields = event["fields"]
    message = fields.get("message")
    facts = event.get("span", {}) if message == "close" else fields
    elapsed = facts.get("elapsed_us")
    if elapsed is not None:
        counts["timed"] += 1
        counts["elapsed_us"] += elapsed
        counts["max_elapsed_us"] = max(counts["max_elapsed_us"], elapsed)
    attempt = facts.get("attempt", 1)
    if message == "close" and facts.get("name", "").endswith("_claim"):
        counts["completion_retries"] += max(0, attempt - 1)
    # The Worker emits the initial claim and its retries only on failure.
    if message == "Worker claim failed" and attempt > 1:
        counts["claim_retries"] += 1
    status = facts.get("status", 0)
    outcome = facts.get("outcome")
    failed = (status >= 500 or facts.get("sql_state") or level == "ERROR"
              or message in {"Worker claim failed", "Worker attempt failed"}
              or outcome in {"admission_refused", "unavailable", "settled_failed", "contended", "stale_fence"}
              or (facts.get("command_kind") and outcome and outcome not in ROUTINE_COMMANDS)
              or facts.get("observation") in {"pre_dispatch_refusal", "outcome_unknown", "rejected", "not_submitted"})
    if failed or status >= 400:
        counts["failures"] += 1
    if level == "ERROR":
        return "error"
    if level == "WARN":
        counts["warnings"] += 1
        return "warning"
    if failed or attempt > 1:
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

    def accept(self, line, size, now):
        self.expire(now)
        counts = self.counts(now)
        counts["records"] += 1
        counts["bytes"] += size
        counts["max_record_bytes"] = max(counts["max_record_bytes"], size)
        if line is None:
            counts["oversize"] += 1
            self.drop("oversize", counts, now)
            return
        try:
            if not line.endswith(b"\n"):
                raise ValueError
            event = json.loads(line)
            if not event["target"].startswith("storyos"):
                raise ValueError
            priority = classify(event, counts)
        except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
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
        summary = dict(kind="diagnostic_summary", sampled_at_unix_ms=time.time_ns() // 1_000_000,
                       retained_bytes=self.used,
                       retained_records=sum(map(len, self.rows.values())),
                       pressure=bool(self.pressure_until), totals=totals, buckets=buckets)
        # A slow report must not keep an evicted line alive.
        ordered = heapq.merge(*self.rows.values(), key=lambda row: row.sequence)
        return ([weakref.ref(row) for row in ordered] if include_records else []), summary


class Input:
    """Keep one partial line up to INPUT_LIMIT, then count bytes up to the newline."""

    def __init__(self, window):
        self.window = window
        self.pending = b""
        self.size = 0

    def feed(self, chunk):
        parts = chunk.split(b"\n")
        for index, part in enumerate(parts):
            complete = index + 1 < len(parts)
            self.size += len(part) + int(complete)
            if self.size <= INPUT_LIMIT:
                self.pending += part
            else:
                self.pending = None
            if complete or (not chunk and self.size):
                if complete and self.pending is not None:
                    self.pending += b"\n"
                self.window.accept(self.pending, self.size, time.monotonic_ns())
                self.pending = b""
                self.size = 0
        return bool(chunk)


def write_all(data):
    remaining = memoryview(data)
    while remaining:
        remaining = remaining[os.write(2, remaining):]


class Reports:
    """One optional writer. A full or closed report destination cannot stop the stderr reader."""

    def __init__(self):
        self.requests = queue.Queue(maxsize=1)
        self.results = deque(maxlen=3)
        self.slow = False
        threading.Thread(target=self.write, daemon=True).start()

    def send(self, window, records, exit_status=None):
        now = time.monotonic_ns()
        window.expire(now)
        # One result per active, queued or new request. Only the reader removes results.
        while self.results:
            when, result = self.results.popleft()
            if when + window.age > now:
                window.counts(now)[result] += 1
        if exit_status is not None:
            try:
                self.requests.get_nowait()
            except queue.Empty:
                pass
            else:
                window.counts(now)["reports_dropped"] += 1
        if self.requests.full():
            window.counts(now)["reports_dropped"] += 1
            self.slow = True
            return
        if self.slow:
            self.slow = False
            window.counts(now)["report_recoveries"] += 1
        rows, summary = window.snapshot(now, records)
        done = None
        if exit_status is not None:
            summary["exit_status"] = exit_status
            done = threading.Event()
        start = window.buckets[0][0] if window.buckets else now
        self.requests.put_nowait((start + window.age, rows, summary, done))
        if done:
            done.wait(timeout=1)

    def write(self):
        while True:
            self.deliver(*self.requests.get())

    def deliver(self, expires, rows, summary, done):
        try:
            if expires <= time.monotonic_ns():
                self.results.append((time.monotonic_ns(), "reports_expired"))
            else:
                self.report(rows, summary)
        except OSError:
            self.results.append((time.monotonic_ns(), "report_errors"))
        if done:
            done.set()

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
    stream = Input(window)
    command = b""
    while True:
        now = time.monotonic_ns()
        window.expire(now)
        ready, _, _ = select.select(inputs, [], [], window.timeout(now))
        if child.stderr in ready and not stream.feed(os.read(child.stderr.fileno(), INPUT_LIMIT)):
            status = child.wait()
            if once or status:
                reports.send(window, True, status)
            return status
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
            status = run(child, Window(args.max_bytes, args.max_age_ms), args.mode == "once")
            return 128 - status if status < 0 else status
        except KeyboardInterrupt:
            return 130
        finally:
            if child.poll() is None:
                child.terminate()


if __name__ == "__main__":
    sys.exit(main())
