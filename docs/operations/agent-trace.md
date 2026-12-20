# Read an Agent Trace

Use the local developer command on a Unix host. Start the Server with `STORYOS_AGENT_TRACE_DIR` set to a new directory in a private location. The Server creates the directory with mode `0700`. It refuses an existing path. Without this setting the Server has no Agent Trace listener. This option adds no Web route.

Use the same operating system account as the Server. Supply the exact Origin of the Server and the handle of a current Client Session Binding on standard input. Keep the handle in a private file or pipe. Do not put it in the argument list. A Project ID and a Run ID select records only.

For example, on a disposable instance with a test session:

```sh
python3 scripts/agent-trace.py "$STORYOS_AGENT_TRACE_DIR" http://127.0.0.1:3000 summary \
  018f0000-0000-7001-8000-000000000002 018f0000-0000-7001-8000-000000000003 \
  --text < "$SESSION_FILE"
```

```text
run 018f0000-0000-7001-8000-000000000002/018f0000-0000-7001-8000-000000000003 memory_capture completed task=step_limit evidence=available parent=-
```

Omit `--text` for JSON Lines. The Run completed, but the Memory capture reached its step limit. `available` refers to the task outcome only. A recorded answer does not prove the quality of a result. `pending` means that the Run still has work. `missing` means that the reader cannot establish an outcome. The Project ID also applies to the parent Run ID of a Subrun.

Each invocation checks the current session, the Origin, the Host, the Project Scope, and the Run. It reads one summary in a read-only transaction on the Server pool. It sends no transcript and keeps no copy. A refusal gives no record. The local listener handles one request at a time and closes a stalled exchange after 15 seconds. Only the request has a two-byte length prefix.

To disable the command, stop the Server and start it without `STORYOS_AGENT_TRACE_DIR`. Remove the old socket and its directory after the Server stops.
