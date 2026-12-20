#!/usr/bin/env python3
"""Read Agent Trace records from the local Server. Give the session handle on standard input."""

import datetime as dt
import json
import os
import socket
import stat
import sys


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


def main(arguments):
    text = arguments[-1:] == ["--text"]
    if text:
        arguments = arguments[:-1]
    if sys.stdin.isatty():
        sys.exit("Give a session on standard input.")
    if len(arguments) == 5 and arguments[2] == "summary":
        fields = dict(run_id=arguments[4])
    elif len(arguments) == 6 and arguments[2] == "compare":
        fields = dict(left=arguments[4], right=arguments[5])
    elif len(arguments) in (7, 8) and arguments[2] == "find":
        fields = dict(from_us=micros(arguments[4]), until_us=micros(arguments[5]),
                      symptom=arguments[6], after=arguments[7] if len(arguments) == 8 else None)
    else:
        sys.exit("Usage: agent-trace.py DIR ORIGIN {summary PROJECT RUN | "
                 "find PROJECT FROM UNTIL SYMPTOM [AFTER] | compare PROJECT LEFT RIGHT} [--text] < SESSION_FILE")
    directory, origin, operation, project = arguments[:4]
    os.chdir(directory)
    folder = os.stat(".")
    endpoint = os.lstat("reader")
    if (folder.st_uid != os.geteuid() or folder.st_mode & 0o077
            or endpoint.st_uid != os.geteuid() or not stat.S_ISSOCK(endpoint.st_mode)):
        sys.exit("Agent Trace unavailable.")
    session = sys.stdin.buffer.read(65536).decode("ascii").rstrip("\r\n")
    request = json.dumps(dict(operation=operation, origin=origin, session=session,
                              project_id=project, **fields)).encode()
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(15)
        client.connect("reader")
        client.sendall(len(request).to_bytes(2, "big") + request)
        with client.makefile("rb") as response:
            record = json.loads(response.readline())
    render = {"summary": summary, "find": page, "compare": comparison}[operation]
    if operation == "find":
        record["from"] = utc(record.pop("from_us"))
        record["until"] = utc(record.pop("until_us"))
    for group in ("candidates", "unknown_time", "unknown_outcome"):
        for item in record.get(group, []):
            item["time"] = utc(item.pop("time_us"))
    print(render(record) if text else json.dumps(record, separators=(",", ":")))


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (OSError, ValueError, OverflowError, KeyError, TypeError):
        sys.exit("Agent Trace unavailable.")
