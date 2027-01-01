#!/usr/bin/env python3
"""Read Agent Trace records from the local Server. Give the session handle on standard input."""

import datetime as dt
import json
import os
import select
import socket
import stat
import sys
import time

import agent_trace_findings
import agent_trace_manuscript


def summary(record):
    results = " results=" + ",".join(record["result_kinds"]) if "result_kinds" in record else ""
    return (f"run {record['project_id']}/{record['run_id']} {record['run_kind']} {record['state']} "
            f"task={record['task_outcome']} evidence={record['evidence']} parent={record['parent_run_id'] or '-'}{results}")


EPOCH = dt.datetime(1970, 1, 1)


def micros(value):
    pattern = "%Y-%m-%dT%H:%M:%S.%fZ" if "." in value else "%Y-%m-%dT%H:%M:%SZ"
    return (dt.datetime.strptime(value, pattern) - EPOCH) // dt.timedelta(microseconds=1)


def utc(value):
    if value is None:
        return None
    return (EPOCH + dt.timedelta(microseconds=value)).isoformat(timespec="microseconds") + "Z"


def candidate(item):
    sources = (f" first_source={item['first_source_run_id']} last_source={item['last_source_run_id']}"
               if "first_source_run_id" in item else "")
    return (f"{item['run_id']} {item['run_kind']} {item['state']} "
            f"{item['time_kind']}={item['time'] or '-'} interval={item['interval']} "
            f"conversation={item['conversation_id'] or '-'} predecessor={item['predecessor_run_id'] or '-'} "
            f"version_of={item['version_of_run_id'] or '-'} parent={item['parent_run_id'] or '-'} "
            f"capture={item['capture_outcome'] or '-'}{sources}")


def page(record):
    lines = [f"run_candidates {record['project_id']} {record['symptom']} [{record['from']},{record['until']}) "
             f"scanned={record['scanned']} matches_on_page={record['matches_on_page']} "
             f"coverage={record['coverage']} truncated={str(record['truncated']).lower()} "
             f"cursor={record['after'] or '-'} next={record['next'] or '-'}"]
    lines.extend("match " + candidate(item) for item in record["candidates"])
    lines.extend("unknown_time " + candidate(item) for item in record["unknown_time"])
    lines.extend("unknown_outcome " + candidate(item) for item in record["unknown_outcome"])
    return "\n".join(lines)


def comparison(record):
    left, right = record["candidates"]
    return (f"run_comparison {record['project_id']} {record['relation']}\n"
            f"left {candidate(left)}\nright {candidate(right)}")


def private_item(record):
    index = record["index"] if record["index"] is not None else "-"
    # A line of data cannot supply another record or a terminal control sequence.
    return (f"private_item {record['project_id']}/{record['run_id']} {record['source']} {record['id']} "
            f"index={index} field={record['field'] or '-'} evidence={record['evidence']}\n"
            + json.dumps(record["content"]))


def calls(record):
    lines = [f"tool_calls {record['project_id']}/{record['run_id']} {record['run_kind']} "
             f"parent_run_id={record['parent_run_id'] or '-'} parent_tool_call_id={record['parent_tool_call_id'] or '-'} "
             f"cursor={record['after'] or '-'} next={record['next'] or '-'} "
             f"truncated={str(record['truncated']).lower()} item_access={record.get('item_access', 'unknown')}"]
    lines.extend(call_lines(record))
    return "\n".join(lines)


def call_lines(record):
    lines = []
    if record["background"]:
        task = record["background"]
        lines.append(f"background outcome={task['outcome']} evidence={task['evidence']} run_effect={task['run_effect'] or '-'}")
    for item in record["calls"]:
        fields = [f"{name}={item[name] or 'unknown'}" for name in
                  ("attempt_id", "decision_id", "operation", "state", "arguments", "result")]
        fields.append(f"effect={item['effect'] or '-'}")
        for name in ("settlement", "destination_class", "external_read", "outbound_disclosure",
                     "late_observation", "late_result", "subrun_id", "prior_refusal_id", "argument_digest_changed"):
            value = item[name]
            if value is not None:
                fields.append(f"{name}={str(value).lower() if isinstance(value, bool) else value}")
        if item["multiple_refusals"]:
            fields.append("multiple_refusals=true")
        if item["operation"] == "start_subrun" and not item["subrun_id"]:
            fields.append("subrun_id=unknown")
        if item["operation"] in ("web_search", "web_fetch") and not item["destination_class"]:
            fields.append("destination_class=unknown")
        lines.append(f"call {item['position']}/{item['call_position']} {item['tool_call_id']} " + " ".join(fields))
    return lines


def steps(record):
    lines = [f"run_steps {record['project_id']}/{record['run_id']} {record['run_kind']} {record['state']} "
             f"cursor={record['after'] or '-'} next={record['next'] or '-'} "
             f"truncated={str(record['truncated']).lower()} item_access={record.get('item_access', 'unknown')}"]
    if record["creation_activity"] is not None:
        lines[0] += f" creation_activity={str(record['creation_activity']).lower()}"
    for item in record["inputs"]:
        lines.append(f"input {item['position'] or '-'} {item['kind']} {item['input_id']}")
    lines.extend(step_lines(record))
    return "\n".join(lines)


def step_lines(record):
    lines = []
    for item in record["attempts"]:
        usage = item["usage"]
        tokens = usage["kind"]
        if tokens != "unknown":
            tokens += f":{usage['input_tokens']}/{usage['output_tokens']}"
        links = "".join(f" {name}={item[name]}" for name in (
            "decision_id", "related_attempt_id", "retrieval", "compaction", "installed_from",
            "prior_run_id", "prior_attempt_id", "rebuilt_after") if item[name])
        if item["role"] in ("retrieval", "late_retrieval", "successor", "abort", "successor_abort") and not item["related_attempt_id"]:
            links += " related_attempt_id=unknown"
        if item["role"] == "compaction" and not item["prior_attempt_id"]:
            links += " prior_attempt_id=unknown"
        flags = "".join(f" {name}" for name in ("late_evidence", "observed_after_cancellation") if item[name])
        if item["role"] == "decision":
            flags += " rebuilt=" + ("true" if item["rebuilt"] else "unknown")
        timing = item["gateway_elapsed_us"]
        counts = " ".join(f"{key}={item[key] if item[key] is not None else 'unknown'}"
                          for key in ("output_items", "unconfirmed_items", "observed_items"))
        lines.append(f"step {item['position']} {item['role']} {item['attempt_id']} invocation={item['invocation_id']} "
                     f"{item['dispatch']} observation={item['observation'] or 'unknown'}{links}{flags} "
                     f"request={item['request']} output={item['output']} {counts} "
                     f"usage={tokens} cost=unknown duration_us=unknown "
                     f"gateway_elapsed_us={timing if timing is not None else 'unknown'}")
    return lines


def gateway_times(records, path):
    """A dispatch span measures one gateway call, including work around the exchange."""
    expected = {}
    for record in records:
        for item in record["attempts"]:
            role = item["role"]
            kind = ("retrieve" if role in ("retrieval", "late_retrieval") else
                    "abort" if role in ("abort", "successor_abort") else "create")
            expected[(record["project_id"], record["run_id"], item["attempt_id"])] = (kind, item)
    times = {}
    try:
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW), "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode):
                return
            remaining = info.st_size
            while remaining:
                line = stream.readline(min(remaining, 65536))
                if not line.endswith(b"\n"):
                    return
                remaining -= len(line)
                event = json.loads(line)
                if (event.get("target") != "storyos_application::model_gateway"
                        or event.get("fields", {}).get("message") != "close"):
                    continue
                span = event.get("span", {})
                attempt = (span.get("project_id"), span.get("run_id"), span.get("model_attempt_id"))
                if (span.get("name") != "dispatch" or attempt not in expected
                        or span.get("request_kind") != expected[attempt][0]):
                    continue
                elapsed = span.get("elapsed_us")
                valid = attempt not in times and type(elapsed) is int and 0 <= elapsed < 2**64
                times[attempt] = elapsed if valid else None
    except (OSError, ValueError, TypeError, AttributeError, RecursionError):
        return
    for key, (_, item) in expected.items():
        item["gateway_elapsed_us"] = times.get(key)


def progress(record):
    lines = [f"run_progress {record['project_id']}/{record['run_id']} {record['run_kind']} state={record['state']} "
             f"terminal={str(record['terminal']).lower()} snapshot={record['snapshot']} gaps={','.join(record['gaps']) or '-'} "
             f"steps_after={record['steps_after'] or '-'} calls_after={record['calls_after'] or '-'} "
             f"parent_run_id={record['parent_run_id'] or '-'} parent_tool_call_id={record['parent_tool_call_id'] or '-'}"]
    lines.extend(step_lines(record))
    lines.extend(call_lines(record))
    return "\n".join(lines)


def connect(client, directory):
    os.chdir(directory)
    folder = os.stat(".")
    endpoint = os.lstat("reader")
    if (folder.st_uid != os.geteuid() or folder.st_mode & 0o077
            or endpoint.st_uid != os.geteuid() or not stat.S_ISSOCK(endpoint.st_mode)):
        sys.exit("Agent Trace unavailable.")
    client.connect("reader")


def wait_for_reader(seconds, client=None):
    """Stop on a closed output pipe, including during a reconnect delay."""
    poll = select.poll()
    mode = os.fstat(sys.stdout.fileno()).st_mode
    if stat.S_ISFIFO(mode) or stat.S_ISSOCK(mode):
        poll.register(sys.stdout, select.POLLERR | select.POLLHUP)
    if client is not None:
        poll.register(client, select.POLLIN)
    events = poll.poll(seconds * 1000)
    if any(fd == sys.stdout.fileno() for fd, _ in events):
        sys.exit(0)
    if client is not None and not events:
        raise socket.timeout()


def snapshot(client):
    # The Server waits for an acknowledgement before it sends another line.
    line = bytearray()
    while not line.endswith(b"\n"):
        wait_for_reader(40, client)
        part = client.recv(65536)
        if not part:
            raise ConnectionError()
        line.extend(part)
    if line == b"\n":
        sys.exit("Agent Trace unavailable.")
    return json.loads(line)


def display(record, render, text):
    if not text:
        return json.dumps(record, separators=(",", ":"))
    result = render(record)
    if "explanation" in record:
        result += "\n" + "\n".join(agent_trace_findings.lines(record["explanation"]))
    return result


def follow(directory, request, text, explain):
    received = False
    delay = 0
    while True:
        wait_for_reader(delay)
        try:
            with socket.socket(socket.AF_UNIX) as client:
                client.settimeout(40)
                connect(client, directory)
                client.sendall(request)
                first = True
                previous = None
                accepted = None
                while True:
                    record = snapshot(client)
                    if first and received:
                        record["snapshot"] = "reconnect"
                        record["gaps"].append("reconnect")
                    else:
                        # Repeated cuts after the opening snapshot still need the longer delay.
                        delay = 0
                    first = False
                    received = True
                    if explain:
                        elapsed = (time.monotonic_ns() - accepted) // 1000 if accepted is not None else None
                        previous = agent_trace_findings.observe(record, previous, elapsed)
                    try:
                        print(display(record, progress, text), flush=True)
                    except BrokenPipeError:
                        with open(os.devnull, "w") as sink:
                            os.dup2(sink.fileno(), sys.stdout.fileno())
                        return
                    if record["terminal"]:
                        return
                    client.sendall(b"\n")
                    if explain:
                        accepted = time.monotonic_ns()
        except (ConnectionError, FileNotFoundError, socket.timeout):
            if not received:
                raise
            delay = min(8, delay * 2 or 1)


def ask(directory, origin, session, project, operation, fields):
    """One record, or `None` when the Server refuses the read."""
    request = json.dumps(dict(operation=operation, origin=origin, session=session, project_id=project, **fields)).encode()
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(15)
        connect(client, directory)
        client.sendall(len(request).to_bytes(2, "big") + request)
        with client.makefile("rb") as response:
            line = response.readline()
    return json.loads(line) if line.endswith(b"\n") else None


def manuscript(arguments, text):
    directory, origin, _, project, run = arguments[:5]
    option, value = arguments[5:] or (None, None)
    if option not in (None, "--block", "--claims"):
        sys.exit("Agent Trace unavailable.")
    claims = agent_trace_manuscript.read_claims(value) if option == "--claims" else None
    chapter, _, block = value.rpartition(":") if option == "--block" else ("", "", "1")
    if int(block) < 1:
        sys.exit("Agent Trace unavailable.")
    session = sys.stdin.buffer.read(65536).decode("ascii").rstrip("\r\n")
    reader = (os.path.abspath(directory), origin, session, project)
    record = ask(*reader, "manuscript", dict(run_id=run))
    if record is None:
        sys.exit("Agent Trace unavailable.")
    render = agent_trace_manuscript.evidence
    if option == "--block":
        record, render = agent_trace_manuscript.block_path(record, chapter, int(block)), agent_trace_manuscript.block_lines
    if claims is not None:
        def item(source, name, index=None, field=None):
            found = ask(*reader, "item", dict(run_id=run, source=source, id=name, index=index, field=field))
            return found and found["content"]
        record["claims"] = agent_trace_manuscript.check_claims(record, claims, item)
    print(display(record, render, text))


def main(arguments):
    text = arguments[-1:] == ["--text"]
    if text:
        arguments = arguments[:-1]
    if sys.stdin.isatty():
        sys.exit("Give a session on standard input.")
    if arguments[2:3] == ["manuscript"] and len(arguments) >= 5:
        return manuscript(arguments, text)
    gateway_log = None
    views = arguments[2:3] in (["steps"], ["compare"])
    if views and arguments[-2:-1] == ["--gateway-log"]:
        gateway_log = os.path.abspath(arguments[-1])
        arguments = arguments[:-2]
    explain = (views or arguments[2:3] == ["follow"]) and arguments[-1:] == ["--explain"]
    if explain:
        arguments = arguments[:-1]
    if gateway_log and arguments[2] == "compare" and not explain:
        sys.exit("Agent Trace unavailable.")
    if arguments[2:3] == ["item"]:
        if not 6 <= len(arguments) <= 9:
            sys.exit("Agent Trace unavailable.")
        fields = dict(run_id=arguments[4], source=arguments[5])
        if len(arguments) >= 7:
            fields["id"] = arguments[6]
        if len(arguments) >= 8:
            fields["index"] = int(arguments[7])
            fields["field"] = arguments[8] if len(arguments) == 9 else "text"
    elif len(arguments) in (5, 6) and arguments[2] == "steps":
        fields = dict(run_id=arguments[4], after=int(arguments[5]) if len(arguments) == 6 else None)
    elif len(arguments) in (5, 6) and arguments[2] == "calls":
        fields = dict(run_id=arguments[4], after=arguments[5] if len(arguments) == 6 else None)
    elif len(arguments) == 5 and arguments[2] in ("summary", "follow"):
        fields = dict(run_id=arguments[4])
    elif len(arguments) == 6 and arguments[2] == "compare":
        fields = dict(left=arguments[4], right=arguments[5])
    elif len(arguments) in (7, 8) and arguments[2] == "find":
        fields = dict(from_us=micros(arguments[4]), until_us=micros(arguments[5]),
                      symptom=arguments[6], after=arguments[7] if len(arguments) == 8 else None)
    else:
        sys.exit("Usage: agent-trace.py DIR ORIGIN {summary PROJECT RUN | follow PROJECT RUN [--explain] | "
                 "item PROJECT RUN SOURCE [ID [INDEX [FIELD]]] | "
                 "manuscript PROJECT RUN [--block CHAPTER:NUMBER | --claims FILE] | "
                 "calls PROJECT RUN [AFTER] | steps PROJECT RUN [AFTER] [--explain] [--gateway-log FILE] | "
                 "find PROJECT FROM UNTIL SYMPTOM [AFTER] | compare PROJECT LEFT RIGHT [--explain [--gateway-log FILE]]} [--text] < SESSION_FILE")
    directory, origin, operation, project = arguments[:4]
    session = sys.stdin.buffer.read(65536).decode("ascii").rstrip("\r\n")
    if explain and operation == "compare":
        fields["run_id"] = fields.pop("left")
    sent = "explain" if explain and views else operation
    if operation == "follow":
        request = json.dumps(dict(operation=sent, origin=origin, session=session, project_id=project, **fields)).encode()
        return follow(os.path.abspath(directory), len(request).to_bytes(2, "big") + request, text, explain)
    record = ask(directory, origin, session, project, sent, fields)
    if record is None:
        sys.exit("Agent Trace unavailable.")
    sources = record.pop("sources") if explain else [record]
    if explain and operation == "steps":
        sources[0]["attempts"] = record["attempts"]
    if gateway_log:
        gateway_times(sources, gateway_log)
    if explain:
        agent_trace_findings.explain(record, sources)
    render = {"item": private_item, "summary": summary, "calls": calls, "steps": steps, "find": page, "compare": comparison}[operation]
    if operation == "find":
        record["from"] = utc(record.pop("from_us"))
        record["until"] = utc(record.pop("until_us"))
    for group in ("candidates", "unknown_time", "unknown_outcome"):
        for item in record.get(group, []):
            item["time"] = utc(item.pop("time_us"))
    print(display(record, render, text))


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except KeyboardInterrupt:
        sys.exit(130)
    except (OSError, ValueError, OverflowError, KeyError, TypeError):
        sys.exit("Agent Trace unavailable.")
