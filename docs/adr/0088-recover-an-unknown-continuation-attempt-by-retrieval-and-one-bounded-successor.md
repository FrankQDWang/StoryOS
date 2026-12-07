# Recover an Unknown Continuation Attempt by Retrieval and One Bounded Successor

[#1429](https://github.com/FrankQDWang/StoryOS/issues/1429) makes this decision. The author chose option B on 2026-11-11 ([decision comment](https://github.com/FrankQDWang/StoryOS/issues/1429#issuecomment-6797083734)). It applies the recovery of [ADR 0033](0033-use-volcengine-responses-for-the-first-real-model-path.md) section 5 and [ADR 0057](0057-retrieve-the-stored-response-of-an-unknown-agent-plan-create.md) to the continuation RunStep of [ADR 0085](0085-reenter-each-settled-tool-result-through-context-assembly.md). [#1435](https://github.com/FrankQDWang/StoryOS/issues/1435) delivers the retrieval and this ADR. [#1436](https://github.com/FrankQDWang/StoryOS/issues/1436) delivers the successor, and it writes no second ADR.

## Context

At `main` `93674c51`, the retrieval and the one automatic successor exist only at Decision position 0. A Model Attempt with an unknown outcome on a continuation RunStep (Decision position 1 or later, after the ToolCalls of its Decision settled) makes the Run wait with `{"kind":"outcome_unknown","reason":"unknown_result"}` ([ADR 0086](0086-fence-an-interrupted-tool-call-and-classify-it-from-retained-records.md) section 5). The author then starts a new Conversation, and the research turn is lost: the Exa exchanges and the synthesis stream. In the live record, that stream ran for 5 min 50 s.

The route facts of ADR 0057 apply. Retrieval works only for a response that finished and that the destination stored. A stream that broke before its terminal event returns `404` later.

## Decision

### 1. Retrieval first

When a continuation Attempt has an unknown outcome, the Host records its retrieval subject as at position 0. The subject uses the response reference that the stream committed. When the Attempt retained a reference and the pinned Registration qualifies retrieval, the Host retrieves the original result of the continuation response.

- The Retrieve has its own Destination Attempt, Wire Payload Projection, and Outbound Disclosure Event (ADR 0057). Its retrieval Attempt (`attempt_role` `retrieval`), its Context Assembly manifest (`manifest_role` `retrieval`), and its Operation Requirement (`requirement_role` `retrieval`) have the Decision position of the interrupted Attempt. The manifest and the requirement are copies of the active Context Assembly of that position.
- The admission checks of ADR 0057 do not change. Assistance must be available, and the binding, the Registration, and the qualification must be current. A changed binding or destination keeps the subject unknown with `destination_mismatch`, and no Retrieve leaves the Host.
- The Host admits one Retrieve for one Attempt. A restart does not add a second one: a claimed Retrieve sends nothing again (ADR 0057).
- A complete retrieved response settles the continuation Attempt as the direct continuation does. Core gives its disposition (`response_disposition`). A further function request goes through the batch validation of [ADR 0034](0034-bound-provider-hosted-tool-operations.md): a batch fault rejects the complete batch, and a call that fails only its own exposure or intake is a refused ToolCall (ADR 0091 section 3). A `submit_research` call that settles records its Research Artifact ([ADR 0087](0087-record-a-research-synthesis-as-one-immutable-research-artifact.md)). The response usage belongs to the original Attempt as evidence. The Retrieve has no usage of its own, so nothing is charged twice.
- A `404`, another rejection, and an incomplete result keep the unknown outcome and the worst-case reservation of the original Attempt.

### 2. Then one bounded successor

When the outcome stays unknown after the retrieval, the Host permits at most one automatic successor Attempt for the interrupted continuation Invocation. The conditions of ADR 0033 section 5 apply:

- the same route and the same request;
- the current authorization;
- a budget that covers both Attempts;
- a persisted fence on the predecessor before the successor starts;
- a Recovery Decision and fresh disclosure evidence;
- no unresolved Tool effect. A later Decision position does not prove this: a ToolCall of an earlier Decision can keep an unknown effect when the continuation starts. The Host checks each ToolCall of the Run, as ADR 0033 section 5 requires, before it admits the successor.

A Run Cancellation prohibits the successor. The successor sends the same stored `function_call_output` items, from the stored ToolCall results (ADR 0085), after the original `function_call` items, with the same `previous_response_id`. One physical submission is not charged or disclosed twice. The predecessor keeps its unknown usage and its worst-case reservation until evidence settles them.

### 3. Paused with a reason otherwise

When the conditions fail or the allowance is spent, the Run stops with an inspectable reason: it waits with `outcome_unknown` or pauses with the successor reason. The panel shows the stopped-request sentence of ADR 0057, and the author starts a new Conversation, as before.

`没有收到这次的结果，正文没有改动。请开始新对话重试。`

### 4. Delivery

#1435 delivers section 1, and #1436 delivers sections 2 and 3. The Host records the successor marker of an unknown Attempt at each Decision position, in the same write as the retrieval subject and after it. The successor Attempt, its Context Assembly manifest, its Operation Requirement, and the late Retrieve of the predecessor have the Decision position of the interrupted Attempt. The manifest and the requirement are copies of the active Context Assembly of that position, as for the Retrieve. A ToolCall of the Run that has no observation, or whose outcome Core classifies as unknown, is an unresolved Tool effect: the successor pauses with `unresolved_effect` before its fence. When the ToolCalls of a successor Decision resolve, the next RunStep continues the successor response, and the successor Attempt holds the continuation binding inside its Run. When the outcome of the successor is unknown, the allowance is spent: after the late Retrieve of the predecessor, the Run waits with `outcome_unknown`.

## Considered options

- **A. Retrieval only.** Rejected. A stream that broke before its terminal event returns `404`, so retrieval alone does not recover it.
- **C. A resume in the same Conversation.** Rejected. It loses the synthesis of the turn, and it changes the chain rules of ADR 0033 section 6.
- **D. The status quo with a clearer sentence.** Rejected. Each lost turn repeats the Exa exchanges and the long synthesis stream.

## Consequences

- An unknown continuation Attempt whose response finished and was stored settles without a new Conversation.
- `getAgentRun` shows the retrieval of the latest Decision position that has one.
- The successor marker exists at each Decision position where the retrieval subject is recorded, and the successor follows the retrieval as at position 0. `getAgentRun` shows the successor selection of the shown Decision position.

## Amendment 2026-11-13: the finish rule at each RunStep position

[#1460](https://github.com/FrankQDWang/StoryOS/issues/1460) adds this section. It applies the finish rule of [ADR 0091](0091-replace-the-typed-reply-form-with-host-tools-and-end-each-run-with-an-explicit-finish-call.md) section 4 to the recovery of each RunStep of the tool loop profile.

- A complete response that the retrieval or the successor settles gets the `tool_choice` of its RunStep, and the finish rule settles it as a created response. Its calls become ToolCalls, and a refused call is a result. A text before a `finish` call that counted opens the next RunStep, and that response is the prior response of the next RunStep. A `finish` call that counted ends the Run, and its argument `answer` is the final answer ([ADR 0111](0111-end-a-run-at-the-response-with-the-finish-call-and-take-the-final-answer-from-its-argument.md) sections 2 and 3). The text of the response of the last RunStep is the final answer. [ADR 0111](0111-end-a-run-at-the-response-with-the-finish-call-and-take-the-final-answer-from-its-argument.md) section 4 gives the continuation binding of the next Run.
- The successor sends the same request as its predecessor, so a successor of the last RunStep has `tool_choice: "none"`, and the successor of an ordinary RunStep keeps the `tool_choice` of that RunStep.
- These rules do not change the bound of section 2: one Retrieve and at most one successor for each interrupted Attempt.
