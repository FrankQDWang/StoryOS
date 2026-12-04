---
status: accepted
---

# End a Run at the Response With the Finish Call and Take the Final Answer From Its Argument

The coordinator decided this on 2026-12-04 for [#2067](https://github.com/FrankQDWang/StoryOS/issues/2067), after a live probe of two forms. The author decided the answer after a suggestion (section 6) on 2026-12-04. This ADR amends [ADR 0091](0091-replace-the-typed-reply-form-with-host-tools-and-end-each-run-with-an-explicit-finish-call.md) section 4 and its Considered options, [ADR 0109](0109-show-the-text-that-the-model-writes-in-the-assistant-panel-while-a-run-works.md), and [ADR 0110](0110-let-the-author-choose-the-reasoning-effort-of-the-model-in-the-composer-and-give-the-composer-a-new-layout.md) sections 5 and 7.

## Context

- Before this ADR, each Run of the author and each Subrun ended with two model requests: the response with a `finish` call that counted, and then the closing request with `tool_choice: "none"`, whose text was the final answer (ADR 0091 section 4). The closing request waits for a full model response, also when the answer is one sentence.
- ADR 0091 rejected a `finish` call that carries the answer as its argument for two reasons: the call has no output, and the answer streams as function arguments. Both reasons have an answer now. The next request that names the response gives the `finish` call its empty result (section 4), and the Run Preview decodes the argument while it grows (section 7).
- The probe of 2026-12-04 sent 93 live requests in 28 Runs: 4 Runs of the baseline (12 requests), 12 Runs of form A (the text beside the `finish` call is the answer), and 12 Runs of form B (the argument `answer` of `finish` is the answer). The [probe result](https://github.com/FrankQDWang/StoryOS/issues/2067#issuecomment-7403862530) has the texts and the times, and the tag `evidence/finish-answer-probe-2026-12-04` has the raw evidence.
  - Form A: the text beside the counted `finish` call was absent in 8 of 12 Runs. The rule of the ticket needed the complete answer in 10 Runs or more.
  - Form B: the argument was the complete final answer in each of the 12 Runs. In each Run, the answer was complete 2.0 s to 5.9 s (median 3.3 s) before the closing response settled.
  - The model put no `finish` call in the response of another call (0 of 28 Runs).
  - The real route accepted the first request of a next Run that names the response with the `finish` call and gives the new input and then the output `""` for that call (6 of 6 requests).
  - In form B, the answer of a rewrite or of a continuation often repeated the candidate text (682 output tokens in one response).

## Decision

### 1. The form

Form B. The Host Tool `finish` (ToolSpec `storyos.tool.finish.v2`, Host Tool Registration `018f0000-0000-7001-8000-0000000e0108`) has one required string argument `answer`: the complete final answer of the Run. A question to the author is also a final answer. The argument can be empty.

### 2. The end of a Run

This section amends ADR 0091 section 4. It applies to each Run kind that follows the finish rule: the Run of the author and the Subrun. A background Run has no `finish` call and does not change.

- After a `finish` call that counted, the Run completes. The Host sends no closing request. A `finish` call counts when it settled and no other call of its response was refused, as before. The Worker decides this with the Core rule `finish_counts`. When a response has more than one `finish` call, only the first in item order can give the answer.
- After a `finish` call that does not count, the next request has `tool_choice: "required"`, as each request before a `finish` call had before. Its result tells the model that the author did not get its answer.
- Each request before the last RunStep has `tool_choice: "required"`. The position of the RunStep alone decides the `tool_choice`. The request of the last RunStep is the only request with `tool_choice: "none"`. Its text is the final answer, as ADR 0091 section 5 says. The sentence of the last RunStep (ADR 0103 section 5) replaces the rule of section 6 for that request: it tells the model not to call `finish` and to write the complete final answer as text.
- A text with no `finish` call does not end a Run. The Host sentence of ADR 0110 section 5 says the new action (section 8).
- A response that is cut before it is complete gives the outcome that it gave before: it makes no Decision, and its calls do not settle. This is also true for a response that ends before its first Tool item, and for a complete response with an incomplete item and no call: the response adds no final answer, the Run completes and keeps the results of its earlier RunSteps, and no next RunStep opens. Each background Run keeps its existing rule for such a response.

### 3. The final answer and its readers

The final answer of a Run is the argument `answer` of the `finish` call that counted at the active RunStep of the completed Run, or the text of the `advisory` Decision of the last RunStep. One SQL source in the store gives both, and each reader reads it: the Run read and its results, the earlier turns of a Conversation ([ADR 0102](0102-send-the-earlier-turns-of-a-project-conversation-from-the-host-records-when-a-request-has-no-prior-response.md)), the messages of a Memory capture, and the end of a Subrun. The Run read gives the answer as the `advisory` Decision of the Run, so the panel, the results of the Run, the Proposal decision, and the research synthesis read it as before. The SQL source selects one `finish` call, the first in item order, so each reader gets the same answer. An answer with only white space is no answer: the Run completes with no `answer` result, and the panel shows the sentence of a completed Run with no result. White space is each character with the Unicode property `White_Space`. The SQL source and the last RunStep use this one rule, and the SQL pattern names each character, so the database locale does not change it.

### 4. The next Run of the Conversation

This section amends the amendment of 2026-11-14 of ADR 0091.

- The next Run of a Conversation continues from the response with the `finish` call that ended the earlier Run. That response has function calls, so the first request gives exactly one output for each of them.
- The `finish` call gets its empty result. Each other call of that response gets the Host sentence "StoryOS executed this call for an earlier author request. Its result is not repeated here." The request sends no stored result again: a result is Context, and the Context Assembly of the new Run did not select it ([ADR 0085](0085-reenter-each-settled-tool-result-through-context-assembly.md)).
- The first request sends the current input and then these outputs, as the probe showed. A compaction summary request sends these outputs and then its instruction, as for the calls of the last RunStep.
- A request from the Host records with no prior response (ADR 0102) reads the answer from section 3.
- The compaction estimate (ADR 0056) counts the output of each of these calls.
- A successor Attempt that settles the response with the `finish` call keeps the rule of ADR 0088 section 4 and of ADR 0091: a successor binding is used only in its own Run. The next Run does not continue from it: it refuses before its dispatch with `expiry_rebuild_unknown_create`, as after a successor of the closing request before this ADR. This ADR does not change that rule. The issue [After a Successor Attempt Ends a Run, Each Next Run of the Conversation Refuses](https://github.com/FrankQDWang/StoryOS/issues/2069) owns it. The research synthesis of such a Run keeps the binding of the successor.

### 5. Steering

A steering input that arrives while the response with the `finish` call is in flight gets the answer that a steering input in the closing request got before. The Host retains it. The Run completes at the `finish` call that counted, and then it opens again, and the next RunStep reads the input. Only an input for the last RunStep or for a terminal Run gets `conflicted`, as before.

### 6. The instructions

- The instructions of a Run of the author tell the model to put the complete final answer, also a question to the author, in the argument `answer`, and that the author sees no text outside that argument. The instructions of a Subrun tell it the same for the assistant.
- **The answer after a suggestion.** The author decided this on 2026-12-04. The instructions tell the model: when StoryOS accepted a `propose_edit` call for the author request, the answer is short, it says in one or two sentences what changed and why, and it does not repeat the candidate text, because the author sees that text in the suggestion. The Host does not check or cut the answer.

### 7. The Run Preview

This section amends ADR 0109 section 1 and its Context. The answer text of the Run Preview is the text of the message items of the Model Attempt and then the started `answer` of its first `finish` call, the only call that can give the final answer (section 3). The preview decodes the argument up to the last complete character, so it shows no JSON syntax and no escape sequence. The panel does not change.

### 8. ADR 0110

- Section 5: the Host sentence after a response with no function call says "call a Tool, or call finish with the complete final answer", because no request comes after the result of `finish`.
- Section 7: this ADR delivers "a shorter end of a Run".

### 9. The Registration and the mapping

The instruction text and the Tool declaration change, so the Agent Plan mapping becomes `storyos.volcengine-agent-plan.responses.create.v18`, on the new head Model Registration `018f0000-0000-7001-8000-00000000fa33`. The code removes `fa31` and the mapping `v17`, as ADR 0110 section 2 did for `fa30`. A kept `v17` would need a second end of a Run and a second form of the `finish` call in the code. Thus the installation does the check of [ADR 0097](0097-keep-only-the-current-model-registrations-and-request-mapping-in-the-code.md) before the upgrade: a read shows that no Run that can continue (queued, paused, or working) exists on the instance.

## Considered options

- **Form A: the text beside the `finish` call is the answer.** Not selected: the probe found no text in 8 of 12 Runs, although the instruction asked for it.
- **Keep the closing request.** Rejected: it costs one model request in each Run, about 3.3 s at the effort `medium`, and the probe showed that the argument holds a complete answer.
- **The Host checks or cuts a long answer after a suggestion.** Rejected by the author: the instruction asks for a short answer, and the Host does not change the text of the model.

## Consequences

- Each Run that ends at a `finish` call that counted sends one model request fewer.
- A text that the model writes beside the `finish` call is not the answer. [The Final Answer of a Run Can Refer to a Text That the Author Does Not See](https://github.com/FrankQDWang/StoryOS/issues/1832) stays open, and the coordinator decides it after the live check.
- The Run Preview shows the answer while the model writes the argument.
- A database with a Run that can continue on `fa31` must finish or cancel that Run before the upgrade (section 9).
