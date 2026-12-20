# Read an Agent Trace

Use the local developer command on Unix. The Server holds the current Client Session Bindings in memory. A private Unix socket lets the command use those bindings and the Server connection pool. This option adds no Web route. Without `STORYOS_AGENT_TRACE_DIR`, the Server has no Agent Trace listener.

## Start the reader

Use a disposable instance with its usual Server settings. In the Server shell, select a new directory under a private temporary directory. The Server creates the last directory with mode `0700`. For example, run these commands from the release package directory.

```sh
trace_root=$(mktemp -d)
export STORYOS_AGENT_TRACE_DIR="$trace_root/trace"
printf '%s\n' "$STORYOS_AGENT_TRACE_DIR"
./storyos-server --web-root web
```

In a second shell, use the same operating system account. Set `trace_dir` to the path that the first shell printed. Use the exact Origin that the Server printed. The command derives the Host from that Origin. Supply the handle of a current Client Session Binding on standard input through a private file or pipe. Keep the handle off the command line. A Project ID and a Run ID select records only.

## Read one summary

Run the command from the repository. This example uses test IDs and the path of a private test session file.

```sh
python3 scripts/agent-trace.py "$trace_dir" http://127.0.0.1:3000 summary \
  018f0000-0000-7001-8000-000000000002 018f0000-0000-7001-8000-000000000003 \
  --text < "$SESSION_FILE"
```

```text
run 018f0000-0000-7001-8000-000000000002/018f0000-0000-7001-8000-000000000003 memory_capture completed task=step_limit evidence=available parent=-
```

Omit `--text` for JSON Lines. The Run completed, but the Memory capture reached its step limit. `available` refers to the task outcome only. A recorded answer does not prove the quality of a result. `pending` means that the Run still has work. `missing` means that the reader cannot establish an outcome. The Project ID also applies to the parent Run ID of a Subrun.

For an author Run, `result_kinds` lists the available Proposal and Research Artifact kinds, even with no final answer. The list gives no order of events. A counted blank answer gives `empty_answer`. A Run with a Proposal or a Research Artifact but no answer record gives `result_recorded`. A Subrun with no answer that its parent can use gives `no_result`, or `conversation_too_long` for that refusal.

Each invocation checks the current session, the Origin, the Host, the Project Scope, and the Run. It reads one summary in a read-only transaction. It sends no transcript and keeps no copy. A refusal gives no record. The local listener handles one request at a time and closes a stalled exchange after 15 seconds. Only the request has a two-byte length prefix.

## Recover the reader

If the directory exists or the socket cannot start, the Server logs a warning and continues to serve the author. It leaves the existing path alone. A listener that cannot accept a connection waits and tries again.

To restore the reader at the next start of the local Server, choose a new directory in the Server shell. Leave the production settings unchanged. To disable it, unset `STORYOS_AGENT_TRACE_DIR` before the next start. Remove only the socket and directory of your test after that Server stops.
