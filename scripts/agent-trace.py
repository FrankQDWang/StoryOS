#!/usr/bin/env python3
"""Read one Agent Trace from the local Server. Give the session handle on standard input."""

import json
import os
import socket
import stat
import sys


def summary(record):
    results = " results=" + ",".join(record["result_kinds"]) if "result_kinds" in record else ""
    return (f"run {record['project_id']}/{record['run_id']} {record['run_kind']} {record['state']} "
            f"task={record['task_outcome']} evidence={record['evidence']} parent={record['parent_run_id'] or '-'}{results}")


def main(arguments):
    text = arguments[-1:] == ["--text"]
    if text:
        arguments = arguments[:-1]
    if len(arguments) != 5 or arguments[2] != "summary" or sys.stdin.isatty():
        sys.exit("Usage: agent-trace.py DIR ORIGIN summary PROJECT RUN [--text] < SESSION_FILE")
    directory, origin, operation, project, run = arguments
    os.chdir(directory)
    folder = os.stat(".")
    endpoint = os.lstat("reader")
    if (folder.st_uid != os.geteuid() or folder.st_mode & 0o077
            or endpoint.st_uid != os.geteuid() or not stat.S_ISSOCK(endpoint.st_mode)):
        sys.exit("Agent Trace unavailable.")
    session = sys.stdin.buffer.read(65536).decode("ascii").rstrip("\r\n")
    request = json.dumps(dict(operation=operation, origin=origin, session=session,
                              project_id=project, run_id=run)).encode()
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(15)
        client.connect("reader")
        client.sendall(len(request).to_bytes(2, "big") + request)
        with client.makefile("rb") as response:
            record = json.loads(response.readline())
    print(summary(record) if text else json.dumps(record, separators=(",", ":")))


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (OSError, ValueError, OverflowError, KeyError, TypeError):
        sys.exit("Agent Trace unavailable.")
