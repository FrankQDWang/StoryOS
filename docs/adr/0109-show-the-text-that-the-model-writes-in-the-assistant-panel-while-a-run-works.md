---
status: accepted
---

# Show the Text That the Model Writes in the Assistant Panel While a Run Works

The author decided this on 2026-12-01 in conversation. The author selected "show the output while it is generated" as the next work after the small defects ([ADR 0108](0108-fix-the-small-defects-of-the-first-use-of-the-personal-instance.md)). Of two drawn options, the author selected option A: the text of a change grows in the assistant panel, and the manuscript does not change until the Run settles. The coordinator decided the transport and the other items.

## Context

- An Assistant Run on the personal instance takes 60 to 80 seconds. Until the Run settles, the panel shows only `正在处理…`.
- The Worker already streams each model request. It commits the provisional items of a Model Attempt to `storyos.model_attempts.payload->'items'` at 64 events or 500 ms ([ADR 0054](0054-stream-the-agent-plan-response-and-commit-events-at-64-or-500-ms.md)). The text of an answer and the arguments of a Tool call are in these items. The Run read gives the raw items of the decision attempt in its field `items`, with reasoning summaries and Tool arguments, but the Web client does not read that field. While a successor attempt runs, no read gives its items, and no read decodes a partial `candidate_text`.
- The Web client reads the Run (`GET .../agent-runs/{run_id}`) each 2 seconds until the Run settles. The Server has no push channel to a client.
- The answer text of a Run comes from the closing request of the finish rule ([ADR 0091](0091-replace-the-typed-reply-form-with-host-tools-and-end-each-run-with-an-explicit-finish-call.md)). A `propose_edit` call has the arguments `summary` and `changes`. Each item of `changes` has `block_id`, `candidate_text`, and `explanation`, in this order.

  > Amended by [ADR 0111](0111-end-a-run-at-the-response-with-the-finish-call-and-take-the-final-answer-from-its-argument.md) section 7 on 2026-12-04: the answer text comes from the argument `answer` of the `finish` call that counted, and the Run Preview decodes the started argument after the message texts. The panel does not change.
- A later `propose_edit` call of the same Run can revise the candidate of a pending Proposal of that Run (Proposal Growth, [ADR 0071](0071-let-the-agent-grow-a-block-proposal-over-adjacent-chapter-blocks.md)). The model cannot take back text in the middle of one request, but it can revise its change in a later request of the Run.

## Decision

### 1. The Run Preview

While a Run works, the Run read gives a Run Preview. The Run Preview has the provisional text of the Model Attempt that runs now for the active decision position of the Run, also of a successor attempt:

- **Answer text.** The text that the model wrote for the author in that attempt.
- **Change texts.** For the newest `propose_edit` call of that attempt, the `candidate_text` of each item of `changes` that the model started, in item order, with the text that the model wrote so far. The Server reads them from the partial arguments. When the arguments do not yet hold a part of a `candidate_text`, there is no change text.

The read gives no Run Preview after the Run settles. The Run Preview has no reasoning summary, no other Tool arguments, and no other Run internal ([ADR 0040](0040-show-assistance-results-not-run-internals-to-the-author.md)).

### 2. The assistant panel

- **Answer text.** The answer text grows in the panel at the place of the final answer.
- **Change text.** The change texts grow in the panel under the line `正在写修改建议…`, one paragraph for each text, in a box that is not a Proposal. The panel shows no Accept, no Reject, and no link for it. The manuscript and the editor do not change.
- **Between requests.** When a new request of the Run starts and has no text yet, the panel keeps the last text that it showed until new text arrives or the Run settles.
- **Revision by the model.** When a later `propose_edit` call of the Run revises the change, its text replaces the earlier text in the box as it grows. Nothing that the panel showed binds the model: only the settled Proposal counts, and the author can still edit, accept, or reject it.
- **Settlement.** When the Run settles, the panel shows the results of the Run as it does today, and the Run Preview goes away.
- **Before text.** While the model reads or searches and writes no text, the panel shows `正在处理…`, as today.

### 3. Transport

- The Web client reads the Run each 500 ms while the Run works, one read at a time. After the Run settles, it reads no more, as today.
- StoryOS adds no new channel: no Server-Sent Events, no WebSocket, and no database notification.

  > Replaced by [ADR 0112](0112-wake-the-worker-and-the-server-with-a-database-notification-and-push-the-run-read-to-the-page.md) on 2026-12-04. The second item no longer holds: StoryOS has the Wake Notification and the Run Watch route of the Server. The first item stays in force until the page change of ADR 0112 section 6 merges: until then the Web client reads the Run each 500 ms.

### 4. Authority

The Run Preview is a display only. It is not a result, not a Proposal, and not evidence. No command uses it. The settled Agent Decision and the Proposal stay the only authority ([ADR 0054](0054-stream-the-agent-plan-response-and-commit-events-at-64-or-500-ms.md)).

## Consequences

- This changes ADR 0040 in one point: the author sees the provisional text of the answer and of a change while a Run works. The author sees no other Run internal.
- Option B, a change that grows in the manuscript as grey text, is not in scope. It needs a lock of the block and rules for input near that block.
- A Subrun shows no Run Preview.
- The Run read is four times as frequent while a Run works.
