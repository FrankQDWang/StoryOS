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

Omit `--text` for JSON Lines. The Run completed, but the Memory capture reached its step limit. `available` means that the reader can establish the task outcome. A recorded answer does not prove the quality of a result. `pending` means that the Run still has work. `missing` means that the reader cannot establish the outcome or that a settled call lacks its result or a link to its effect. The Project ID also applies to the parent Run ID of a Subrun.

For an author Run, `result_kinds` lists the available Proposal, replacement suggestion, Research Artifact and Memory write kinds, even with no final answer. The list gives no order of events. The Host writes the Memory version before it settles `write_memory` in the same transaction. A request alone is insufficient. If the Tool result is missing after cancellation, the summary keeps `cancelled` and `memory_write` and gives `evidence=missing`. This evidence does not show that the entry still exists or that a reader can inspect its version.

A counted blank answer gives `empty_answer`. A completed Run with a recorded effect but no answer record gives `result_recorded`. A settled response at the RunStep limit with a continuation, no Decision and no result gives `no_result` only when the evidence is complete. A missing Proposal or Research Artifact link alone gives `unknown` when there is no other result. A Subrun with no answer that its parent can use gives `no_result`, or `conversation_too_long` for that refusal.

Each invocation checks the current session, the Origin, the Host and the Project Scope. The Server checks them again before it sends a one-time answer. A summary requires the selected Run in that Project. A Subrun also requires the stored request of its parent. Each read uses a read-only transaction. The command keeps no transcript. A refusal gives no record. The local listener permits one database read at a time and closes a stalled exchange after 15 seconds. Only the request has a two-byte length prefix.

## Follow one Run

```sh
python3 scripts/agent-trace.py "$trace_dir" "$origin" follow "$project" "$run" < "$SESSION_FILE"
```

Use `--text` for the same facts in short form. Each `run_progress` record gives the current state, the last four positions with Model Attempts and the last four ToolCalls in one snapshot. It gives no private content. The reader does not request an item, search Project Activity for the inputs or read a log.

The first snapshot is `initial`. A Run Watch notice can cause a `change` if the view changed. The reader also reads again after 15 seconds without output and gives a `refresh`, even after a missed notice. After the first snapshot, a lost connection, an incomplete line or a temporary store failure starts recovery. The command waits 1 second, checks the socket again and requests a new snapshot. It marks that snapshot `reconnect`. For repeated cuts it doubles the wait to a maximum of 8 seconds. The next snapshot on a connection resets the wait. The limit for silence from the Server is 40 seconds. A refusal or a failure before the first snapshot stops the command.

Use the Project, Run and Attempt or ToolCall ID to compare snapshots. Replace the previous view. A repeated ToolCall or token count gives no new effect or usage. Read `gaps` as follows.

- `earlier_steps` or `earlier_calls` means that older positions or calls are outside the view. To recover them, start `steps` or `calls` without a cursor. Follow each `next` until the page contains `steps_after` (a position) or `calls_after` (a ToolCall ID). These values identify the last entries before the view. Pass the value as the cursor to read the page in the view again.
- `unobserved_interval` or `reconnect` means that a snapshot cannot establish each intermediate state. Notices can combine. Read the pages again for the current evidence. These reads cannot recover a state that the Host did not keep.

Each follow shares the existing Run Watch listener. The Server checks current access on each read. It permits up to four local follows and holds no database connection during a wait. Each reader has one pending notice and one snapshot to accept. The command acknowledges a snapshot after it writes the output. The Server waits up to 15 seconds for this acknowledgement. A slow reader can miss intermediate states.

A terminal Run ends the follow. A paused author Run or one that waits for a decision can resume. The command keeps it open. Press Control-C or close the output pipe to stop the reader. This does not cancel the Run. With no reader, the Server does no Agent Trace reads.

## Read the Model Attempts of one Run

```sh
python3 scripts/agent-trace.py "$trace_dir" "$origin" steps "$project" "$run" < "$SESSION_FILE"
```

The first page gives the initial message and each retained steering input of an author Run by reference. The initial input uses the Run ID. It has no recorded position and gives `null`, or `-` in text. A steering input uses its own ID and the position of the RunStep that can read it. A retained input alone does not prove that the model received it.

The first page searches Project Activity after the creation of this Run. An old Run can have many later events in its Project. If the creation event is missing, `creation_activity=false` and the search covers the Project. The number of steps per page does not limit the cost of this search.

One JSON line gives up to four positions with recorded Model Attempts. The first RunStep has position zero. A step can have no Attempt yet. When `truncated` is true, pass `next` after the Run ID. Each page checks access again and uses a new snapshot. To see later work at the same position, read that page again.

The position orders the steps. Within a step, the role groups the Attempts for display. Only a stored link shows a cause. Neither row order nor ID order gives the time of an Attempt.

- The Project, Run and `attempt_id` together identify the request and the output. `request=stored` means that the record has a serialized request. The command gives no private content.
- `output_items` counts the items of the Attempt. A provisional item, an incomplete Retrieve or a batch with the refusal `response_incomplete` can give `partial`. The response can be incomplete even when each item is complete. A committed Decision can have complete items and an uncertain dispatch. An empty list alone gives no proof of an empty response. A missing list gives `missing`.
- `unconfirmed_items` counts the separate stream items that the response did not confirm. `observed_items` counts the separate response items after cancellation. A null count means that the list is absent. An observation after cancellation gives no Decision.
- A Retrieve or Abort identifies its subject with `related_attempt_id`. A successor uses this field for the earlier Attempt of the same Invocation. A missing link stays unknown. `retrieval` gives the recorded disposition on the original Attempt. `late_evidence` marks a later reconciliation of its usage. A later reconciliation and an observation after cancellation are separate records.
- `rebuilt=true` requires a recovery record or a full input after a confirmed reference rejection in the same Run. When the Attempt has a matching rejection, `rebuilt_after` identifies the rejected Attempt. A recovery record can also identify the prior Run and Attempt. It names the new Attempt and Invocation even when a steering input put the first request after position zero. Without proof the rebuild stays unknown.
- `compaction` gives the state of the summary. Its `prior_run_id` and `prior_attempt_id` identify the source in this Conversation. `installed_from` links a request to the summary Attempt that supplied its context.
- Count the usage of each distinct Attempt once. The original Attempt holds its recovered usage. The Retrieve does not report those tokens again. The short form gives the input and output counts in that order. A reported zero differs from unknown usage. The records have no total duration or cost for an Attempt.

### Check a gateway observation

Give a local file of the JSON Lines that the Worker wrote on standard error. The file is optional. The command reads it locally after the Server returns the page. The Server receives no log or file name.

```sh
python3 scripts/agent-trace.py "$trace_dir" "$origin" steps "$project" "$run" \
  --gateway-log "$worker_log" --text < "$SESSION_FILE"
```

`gateway_elapsed_us` gives the elapsed microseconds of one recorded Model Gateway dispatch. This span includes work around the exchange. It does not give the full duration of the Attempt. The command accepts one close event for the Project, Run, Attempt and request kind in the given file. The command ignores other request kinds before it counts matches. An Abort can refer to the Attempt of a Create. A missing, ambiguous or invalid observation leaves this time unknown. A retry can give more than one event for an Attempt. The command does not add their times or use the log to fill in usage. Use a regular file of complete lines up to 65,536 bytes each.

## Read the ToolCalls of one Run

```sh
python3 scripts/agent-trace.py "$trace_dir" "$origin" calls "$project" "$run" < "$SESSION_FILE"
```

One JSON line gives up to four ToolCalls. Use `--text` for the same facts in short form. If `truncated` is true, pass `next` after the Run ID. The cursor must be a ToolCall of this Run. Each page checks access again. Each read has a new snapshot. Read an earlier page again for a change to a call on that page.

Use the Project, Run and `tool_call_id` as the reference for the arguments, result and effect evidence. The command gives no private text or native call identifier. `position` and `call_position` give the RunStep and the order in the model request. The Host can execute the calls in another order. `attempt_id` and `decision_id` link the call to the Model Attempt. An unknown operation has no verified name from its Registration. For an earlier Host Registration, the Step Snapshot of the same Invocation must confirm a ToolSpec that this release supports.

- `state` gives the ToolCall state. `result` distinguishes a stored result, an empty result, missing evidence, a pending result and an unavailable result. A validation refusal can have a stored reason. A remote call that the Host refuses before dispatch has `destination_class=not_attempted`. If this refusal requires no result, `result=unavailable`. A required result that is absent gives `missing`. A settled call alone does not show that the Run did its task.
- `prior_refusal_id` identifies a refusal of the same registered operation in an earlier RunStep. Other steps can occur between the calls. The Context Assembly of this Attempt must list that exact refusal as a source. The reader counts each refusal once. With more than one match, `multiple_refusals=true` and the reader selects none. `argument_digest_changed` compares the stored digests. A validation refusal can have the original text instead of the normalized arguments. These facts help find a retry. They cannot prove the intent of the model.
- `subrun_id` comes from the Subrun Request of the call. Use the same Project and that Run ID with `summary`, `steps` or `calls`. The child page gives `parent_run_id` and `parent_tool_call_id`. Both Runs and the parent ToolCall must belong to this Project. For an earlier Host Registration, the Step Snapshot of the Invocation must confirm the Tool and its Registration. Without that evidence, the parent page gives no child reference and the child page is unavailable. The Run summary can still show the parent Run from the request.
- `effect` identifies a recorded Proposal, Research Artifact, Memory write, plan update, Subrun or external read. A null value (`effect=-` in text) gives no proof of a new effect. The Proposal and Research Artifact need the records of the same Decision. A change to an existing Proposal gives `proposal_revision` from the Revision and its location. The Host writes the Memory version before it settles `write_memory` in one transaction. This proves a past write. It gives no current state of the entry. The plan is in its settled call. Use the Run summary for the task outcome.
- For a background Run, `background` gives its outcome and evidence. Its `run_effect` can show recorded Memory observations, a Memory write in a consolidation pass or a recorded Character Intent. A consolidation can apply a flag. These records identify the capture or pass. They do not identify a specific ToolCall.
- For a remote call, read `external_read` and `outbound_disclosure` separately. A confirmed Destination Attempt can have a native error. An unknown call may have run. A terminal answer after a fence gives the destination class `partial`. The call stays `unknown`. A late result is `evidence_only` and gives no second effect or result to the Run.

The limit on the page controls the number of calls in the output. To verify a link, the reader can check earlier refusals of this Run and the context of the Attempt. A large context or a long history can increase the cost.

## Follow the manuscript evidence of one Run

```sh
python3 scripts/agent-trace.py "$trace_dir" "$origin" manuscript "$project" "$run" --text < "$SESSION_FILE"
```

One record covers the full Run. It gives identities, Block numbers and quantities, and no manuscript text. A Block number counts from 1 in the Revision that the same line names.

- `scope` is the manuscript text that the Tools can read: the full Project. It also names the Current Chapter of the first request and its Revision.
- `request` gives the Model Attempt of each decision position, and if the provider got the request. When a Steering Input opens the next RunStep before the request goes out, the earlier position has no Model Attempt, and no `request` line and no `opening` line. `text_items` gives the indexes of the output items that have a message text. `model_turns` counts the decision positions whose request the provider got, also when it refused the request. `opening` gives the Working text of a request when it differs from an earlier one.
- `call` gives one manuscript ToolCall. `returned` gives its whole Blocks, and `cut` gives the part of a Block. `omitted` gives the Blocks that the call found and left out: `result_limit` or `rank_limit`. A hybrid search finds the first 40 passages of its list by exact terms and the first 40 of its list by meaning, so a passage after place 40 of a list is not in the record. The record names the first 500 of them and counts the others in `unnamed_blocks`. `omission_record=unknown` means that the call is from before this record. A search of that time recorded a Block that its result cut as a whole Block, so `returned` can be too large for a call with `omission_record=unknown` and `form=excerpt`.
- `delivery` names the first request that had the result of the call. `form=excerpt` means that the model got only a part of a Block or of its open suggestion: the result has the part, or the request cut the result. A returned result with no sent request did not reach the model. `later_requests` counts the later requests whose record lists the result. A request that continues a response does not send the result again, so this is no count of sends.
- `expands` names the Blocks of which this call gives more than a call of an earlier response, which found them and cut them or left them out. A call that gives the same part or a whole Block again is a repeat.
- `given_chars` and `batch_chars` count characters by their first source: new text, text of an earlier call of the same response, text of the opening context, text of an earlier response, or text of an earlier Run that this Run continues. The earlier Runs end at one that sent its full input again in its work. A repeat is a Block with the same text. `reread` is the part of the repeats that `read_chapter` gave again by its place. A repeat does not show that the model still had the text, because a compaction can replace it.
- `draft` gives each Block that a `propose_edit` call changes, and its base Revision. A line with `proposal_id=-` is of a change that did not open, so the Author did not get its text. A change of a Run from before the Tool `propose_edit` has `tool_call_id=-`, and `--claims` gives `unavailable` for it. A `propose_replacement` change has no `draft` line. `citation memory` and `citation research` give the sources that the Run named, with the decision position, and the version of each Memory Entry. The model names no manuscript source, so `citation manuscript=not_stated`.
- `first_paragraph` gives the microseconds from the admission of the Run to the time when the store had the first complete paragraph of a change or of the final answer. The time of a change is of the first response whose change opened. A response that did not stream gives no time.
- `usage` covers each model request that left StoryOS, also a compaction request and a rejected request, so its count can be above `model_turns`. It does not count the embedding requests of a search by meaning. `usage reported` has the tokens that the provider reported. `usage estimated` has the estimates of StoryOS, and no total adds the two. The price of the route is not recorded, so the charge is unknown. A count of characters is not a count of billed tokens.

To follow one candidate, add `--block "$chapter:$number"`. The command takes one `--block`, and a number starts at 1. The output gives each event of that Block number in the order of the decision positions. A request comes before its response, so a `draft` comes before the `delivery` of a result of the same response. The events are `opening`, `returned`, `cut`, `omitted`, `delivery`, `expansion` and `draft`. The event `unknown` means that a call did not name each Block that it left out.

### Check the claims of a draft

A delivered passage does not show that the model understood it. For a controlled evaluation, write a local file of claims. Keep a file about a private manuscript out of the repository.

```json
{"claims": [{"id": "key-hidden", "chapter_id": "...", "revision_id": "...", "block": 4,
  "source": "Mara hid the brass key", "agrees": ["Mara hid the key"], "contradicts": ["Mara never hid the key"]}]}
```

Add `--claims "$claims"`. The command reads the draft and the source by the private items of this Run, and it compares them with the exact words of the file. The draft is the text of the `propose_edit` changes that opened, or the answer of a completed Run with no such change. The output has no text. It gives these facts separately for each claim:

- `delivery`: the best delivery of the Block, and one that confirms the source comes first. `delivered` and `part_delivered` are from a call, and `delivered_in_opening` is from the opening context. A delivery counts only when its request is not after the first response that states the claim, or the last text of a silent draft. Else the value is `delivered_after_draft`, `returned_not_delivered` or `not_returned`.
- `source`: `confirmed` when the words of `source` are in the part of the Block that the request had, and `not_found` when they are not. `not_delivered` means that no delivery counts.
- `draft`: if the draft agrees, contradicts, does both, or is silent.
- `claim`: `correct`, `incorrect`, `unclear` or `not_stated`. It is `not_checked` when the source is not confirmed or the draft is unavailable.

The value `unavailable` of `source` or `draft` means that the command could not read the text. For `source`, it also means that the delivery has `form=excerpt` and the call has `omission_record=unknown`, so no record says which part the model got. It is no statement about the text.

The words of the file decide the result. Read the draft yourself when it can state the fact in other words.

## Read one private item

Use `item` only when you need the private content. The other commands give no private content. For example, to read the text of the first output item of one Model Attempt, run this command.

```sh
python3 scripts/agent-trace.py "$trace_dir" "$origin" item "$project" "$run" \
  output "$attempt" 0 text < "$SESSION_FILE"
```

Use one of these selections after the Run ID. Get the IDs from `steps` or `calls` for this Project and Run.

| Selection | Source |
| --- | --- |
| `initial` | The first author message of this Run |
| `steering INPUT_ID` | The author message of this retained steering input |
| `request ATTEMPT_ID` | The stored serialized request of this Model Attempt |
| `output ATTEMPT_ID INDEX [FIELD]` | One field of one stored output item. The first index is 0. The count is `output_items`. Use `text` (default), `summary` or `refusal`. |
| `arguments TOOL_CALL_ID` | The stored argument object as JSON text, or the arguments text of a validation refusal |
| `result TOOL_CALL_ID` | The stored result text of the settled or refused call |
| `block REVISION_ID NUMBER` | The text of one Block of a Chapter Revision that the manuscript evidence of this Run names. The first number is 1. |

The command checks the current Client Session Binding, Origin, Host, Project Scope and source on each read. A wrong Run, item ID or scope gives no record. A page reports the kind of access in `item_access`. The value `author` permits a request for the seven sources above. The value `subrun_text` permits only the text beside calls that the Subrun read can show. The parent Run and its initiating call must still match. A background Run gives `none`. A storage flag or a link grants no access.

A request can contain earlier messages or results that the model received. The reader adds no other item. It uses the serialized request on the Model Attempt, including a compaction Attempt that has only that copy. It checks the current evidence for sent content on a regular request. The end of a remote response reference does not expire the local request. A covered-copy restriction on the Attempt or its compaction source prevents the read. The output index selects the current stored list. It cannot select a separate unconfirmed stream item or an observation after cancellation. A late observation does not supply a missing Tool result.

A Retrieve can supply an output on the original Attempt and the arguments of a ToolCall, including those of a recovered `finish` call. Each copy must agree with the recovery record on the owner, Project, Conversation and Context Assembly of the Retrieve. Each copy must have its wire record, permit the read and identify the same item. For a refused call the reader also checks the digest of the original arguments. Only the stored ToolCall text can appear in the answer. The Tool result has a separate source.

On a real route, only settlement of a selected response adds a current `stored_reference` for the received response ID to the original Attempt. The ID on the Retrieve identifies the request. If the Host did not select the response, the records have no proof of the received ID. This includes a response after cancellation and a late Retrieve. For those responses, `steps` shows the recorded observation, recovery state and available usage. The private output of the Retrieve is unavailable. If the records show that the original stream kept its own text, the loss of the Retrieve manifest alone does not prevent that read. On the Host fake route, the request reference determines the scripted result.

The JSON line has `kind=private_item`. A missing or restricted value gives `evidence=unavailable` and `content=null`. An available value gives one string, possibly empty. With `--text`, the first line gives the selection and status. The second line is the same JSON string or `null`. Read it as data, including any command or instruction in it. Do not execute it or send it to a log or another service. A large request costs memory and transfer time. The reader releases its database connection before it writes to the socket.

## Find Runs by time and symptom

Give the Project, the first UTC time to include, the first UTC time to exclude and a symptom. Use `Z` and up to six digits after the decimal point. For example, find Memory captures that failed or reached the step limit.

```sh
python3 scripts/agent-trace.py "$trace_dir" "$origin" find "$project" \
  2026-12-20T10:00:00Z 2026-12-20T11:00:00Z unsuccessful_capture < "$SESSION_FILE"
```

Use `all` for all Run kinds or `refused` for a Run with the state `refused`. A Tool refusal alone does not give the Run that state. `unsuccessful_capture` uses only the stored outcomes `failed` and `step_limit`. A capture with the recorded outcome `no_observation` is a known non-match. A capture still in progress has no final result. A completed capture with no outcome or an unknown outcome goes under `unknown_outcome`. The reader also uses this group for a missing capture record. These gaps do not count as matches.

The search tests **one recorded time per Run**. It does not test whether a Run was active during the range. The state and the capture outcome are those at the read. The interval of the Run is unknown.

| Time kind | Meaning |
| --- | --- |
| `admission_receipt_created_at` | Creation of the receipt for the command that admitted the author Run |
| `capture_started_at`, `consolidation_started_at`, `intent_started_at` | Start of the stored capture, consolidation pass or intent pass |
| `first_run_event_recorded_at` | Time of the first stored Run event in event order. This is a fallback when neither source above is available, also for a Subrun. |
| `unknown` | No time from these sources. The Run can appear under `unknown_time`, outside the matches. |

Each line of JSON gives one page. The reader checks up to 16 Runs and reads one more to detect a later page. A key orders the index only. In text, `cursor` gives the previous page key and `predecessor` gives a stored link to a Run. `matches_on_page` can be `none`, `one` or `multiple`. Read each page, even after a page with no matches. When `truncated` is true, repeat the same command with the value of `next` after the symptom. Each read checks access again and has its own database snapshot. New work or a change of state can change the result between pages.

Coverage is `incomplete` when the page has a cursor, a later page, an unknown outcome for the symptom or a match with no known time. Complete coverage refers only to the recorded points for this symptom. It does not establish the end of a Run or an overlap. The search reads no message, model payload, Tool result or failure text. The reader checks the symptom and time after the page read. A complete search reads every page even for a short time range.

## Compare two candidates

Give two different Run IDs from the Project. This example prints short text. Omit `--text` for the same comparison as one line of JSON.

```sh
python3 scripts/agent-trace.py "$trace_dir" "$origin" compare "$project" "$left" "$right" \
  --text < "$SESSION_FILE"
```

The reader checks both Runs in one snapshot and lists them in the order given. It checks the first version of the turn, the stored predecessor and the parent of a Subrun. A predecessor in another Conversation identifies a branch point. A capture has a `capture_source` link to the first and last source Runs that its record names. The reader infers no link to an ID between them. `no_direct_link` means that these records do not show a direct link. It does not exclude a shared path. The reader does not reconstruct older missing links from the order of IDs.

## Explain a Run or compare two Runs

```sh
python3 scripts/agent-trace.py "$trace_dir" "$origin" steps "$project" "$run" --explain --text < "$SESSION_FILE"
python3 scripts/agent-trace.py "$trace_dir" "$origin" compare "$project" "$left" "$right" --explain < "$SESSION_FILE"
```

Add `--gateway-log FILE` after `--explain` to include local gateway observations. Use `--text` last for the short form. Both forms use the same explanation. No finding changes a Run, a prompt, a model setting, validation or a budget. The command makes no model request and opens no private item.

The Server reads the summary and the selected window of each Run in one Project Scope and one database snapshot. It checks the session again before it sends the records. The command uses the same comparisons locally for both output forms. The comparison gives the stored relation. The left Run supplies a reference for the right Run. This order gives no evidence of cause, time or equal tasks.

### Locate a step

Start with `assessment`. Check the Run state, the task outcome and the evidence separately. For example, `recorded` shows that the Host kept an answer, result or observation. It gives no guarantee of quality. A Memory capture at `step_limit` accepted no observations, even with a completed Run. That task failed. Only a single bound Attempt of the active last RunStep in the window gives the position of this limit. A missing outcome stays unknown. A valid `no_observation` means that the capture had no observation to keep. This gives `no_change`. The loss of a Tool result cannot erase a recorded cancellation.

Each finding gives the Run, the step position if known, the available Attempt or ToolCall ID, the facts and an alternative explanation. Look up IDs with `steps` or `calls` for that Project and Run. A `reference` can point to the earlier refusal, another read, a recovery source or a comparison value. Within a step, the order of requests does not prove execution order.

`first_observed_step` is the least position with a finding or a linked source in the selected evidence. It excludes a value used only for comparison. A null position means the evidence does not locate a step. Check `gaps` before you infer where a problem started.

- Each window covers up to four positions with Attempts and up to 16 calls in the range. A comparison reads the first window of each Run. It omits the input history.
- For `later_steps`, use `steps PROJECT RUN NEXT_STEP --explain` with the value of `next_step`. For `earlier_steps`, start without a cursor. For `later_calls`, continue with `calls PROJECT RUN NEXT_CALL`. Only the selected calls can show a repeated read.
- A new command reads a new snapshot. Check the IDs and the current state. The first observed position in a later window can differ from the first occurrence in the Run. An empty list of findings gives no proof about omitted work.

### Interpret the evidence

- A `repeated_refusal` names the same registered operation. A `repeated_refusal_state` identifies refused calls with no verified operation. The operations can differ. A refusal in the context of a later call gives a stronger link. For an earlier Host Registration, the Step Snapshot of the refusal must also confirm the operation before it can count or support a link. A `corrected_refusal` requires that link and a settled effect. This does not prove that the author accepted a Proposal. Several possible sources remain ambiguous.
- A `missing_call_result` finding identifies the step and the settled or refused ToolCall that lost a required result. A confirmed effect still counts. An empty result is available.
- A repeated read needs two settled reads with a stored result, the same registered operation and the same digest of validated arguments. No digest leaves the Server. A second check can be intentional.
- A successor, a Retrieve or a rebuilt input shows a recovery action. Check the recorded observation separately. A partial, unconfirmed or unknown output can still change. Use the Attempt ID of a `missing_evidence` finding to locate a missing request or output. A recovery read does not count the original usage again.
- The totals include each Attempt with reported usage once in this window. A missing count differs from zero. Check `missing` for gaps. To find a large increase, compare with the previous position of the same role in this window. In a comparison also check the same position and role on the left. Flag a value at least twice a positive reference. Compare input tokens of the same kind, total reported tokens or gateway microseconds. This ratio is a local search aid. It sets no execution limit.
- `database_wait` stays unknown. A gateway span cannot attribute elapsed time to the database. For an active Run, use `follow PROJECT RUN --explain`. A `quiet_view` means that two views of a claimed Run on the same connection agree at a refresh. The interval starts after the reader acknowledges the first view. It measures the local wait. It cannot prove a stall. The check starts again after a reconnect and gives no flag for a pause or a wait for the author.

## Recover the reader

If the directory exists or the socket cannot start, the Server logs a warning and continues to serve the author. It leaves the existing path alone. A listener that cannot accept a connection waits and tries again.

To restore the reader at the next start of the local Server, choose a new directory in the Server shell. Leave the production settings unchanged. To disable it, unset `STORYOS_AGENT_TRACE_DIR` before the next start. Remove only the socket and directory of your test after that Server stops.
