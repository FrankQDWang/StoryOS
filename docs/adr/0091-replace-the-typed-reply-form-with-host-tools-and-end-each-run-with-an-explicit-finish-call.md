---
status: accepted
---

# Replace the Typed Reply Form With Host Tools and End Each Run With an Explicit Finish Call

The author decided this on 2026-11-12 in conversation, before the Skill tickets of Stage 6 ([#364](https://github.com/FrankQDWang/StoryOS/issues/364)). This ADR changes how the model gives its result to StoryOS. It changes no rule about what a Proposal or a Research Artifact can hold, and it changes nothing that the author sees in a Run that succeeds. Section 6, as the author amended it on 2026-11-13, adds one change for the author: the panel shows each result of a Run.

## Context

At `main` `8aa2bcb3`, the model gives its result in two different ways:

- **A typed reply form.** The Host instructions tell the model to reply with one JSON object in the message text: an answer, a clarification, a prose change, or a research synthesis ([ADR 0062](0062-make-the-exact-selection-references-of-a-message-the-working-target.md), [ADR 0071](0071-let-the-agent-grow-a-block-proposal-over-adjacent-chapter-blocks.md), [ADR 0087](0087-record-a-research-synthesis-as-one-immutable-research-artifact.md)). The adapter parses that text. A text that does not parse becomes an answer, and the Web client finds the malformed reply by its text. A prose change or a synthesis that fails its validation gives the RunStep no Agent Decision, and the Run completes with no result. The model never reads the reason.
- **A function call.** Since Stage 5, the model asks for web research with a native function call. StoryOS validates the call, executes it, and gives the result to the next RunStep ([ADR 0084](0084-execute-the-research-tool-in-storyos-and-perform-no-provider-hosted-operation.md), [ADR 0085](0085-reenter-each-settled-tool-result-through-context-assembly.md)).

Other facts:

- Stage 6 adds more Tools that StoryOS itself executes. Each new Tool and each new test would be built on the two ways.
- A response that holds a function call with no output cannot be the prior continuation binding of the next Run. ADR 0085 section 2 gives the reason: each native function call needs its output. The next Run then continues from an older response, and the model does not read that turn.
- One Run has no limit on its RunSteps (ADR 0085, Consequences).
- The recorded probe of 2026-11-03 did not qualify `tool_choice`, parallel function calls, more than one function, or a failed function output ([probe record](../research/agent-plan-function-calling-probe-2026-11-03.md)). The probe of 2026-11-12 qualified `tool_choice: "required"`, three function declarations, two function calls in one response, and a function output that is empty or reports a refusal. It did not qualify `tool_choice: "none"` ([probe record](../research/agent-plan-tool-choice-probe-2026-11-12.md)).

## Decision

### 1. The model output of a RunStep is function calls or the final answer

The typed reply form goes. The Agent Decision of a RunStep is one of two things: a request for ToolCalls, or the final answer text of the Run. An ordinary answer and a question to the author are final answer texts. No Tool asks the author a question, because the panel shows a question as text, the same as an answer.

### 2. Three Host Tools

A Host Tool is a Tool that StoryOS executes in its own process. It has no external destination, so its ToolCall has no Destination Attempt and no Outbound Disclosure Event. Its ToolCall record, its validation, and its result stay. A Host Tool can use one embedding request of its own Project before its result, as `hybrid_search_manuscript` does ([ADR 0095](0095-give-the-agent-the-whole-manuscript-through-host-tools-and-add-a-hybrid-search-with-pgvector-and-a-volcengine-embedding-model.md) section 1). That request has its own Embedding Attempt and its own Outbound Disclosure Event, and it is not a Destination Attempt of the ToolCall. StoryOS adds three Host Tools:

- **`propose_edit`.** Its arguments are the block changes of one prose change. It runs the validation of the prose change reply (ADR 0061, ADR 0062, ADR 0071) and opens, revises, or grows the Proposal as that reply did. One call is one change set. Its result says that the Proposal waits for the decision of the author. One response accepts one `propose_edit` call, and the Host refuses a second call of the same response.
- **`submit_research`.** Its arguments are the summary and the cited claims of one research synthesis. It runs the validation of ADR 0087 and records the Research Artifact. One Agent Decision has at most one Research Artifact, as ADR 0087 section 4 says, so the Host refuses a second call of the same response. One Run records at most one Research Artifact: after a call that recorded an Artifact, the Host refuses each later `submit_research` call of that Run.
- **`finish`.** It has no arguments, and its result is empty. Section 4 gives its rule.

A Host Tool gives the Agent no new authority. A Proposal still changes the manuscript only when the author accepts it.

### 3. Each result returns to the model

No Tool stops a Run. Each ToolCall gets a result, and the result enters the next RunStep through the re-entry of ADR 0085. Thus each response with a function call has its outputs in the Provider conversation, and the next Run can continue from it.

A refusal is a result. A call that fails its validation becomes a refused ToolCall, and its result gives the reason in one sentence. The other calls of the same response continue. This replaces the rule that one invalid member rejects the whole batch, and the Run no longer ends with the refusal `tool_request_invalid`. The model can correct the call in the next RunStep.

### 4. A Run ends only after a finish call

The author decided this rule. The model ends its work with a call to `finish`. After the result of that call, the model writes the final answer, and the Run completes. A text with no earlier `finish` call does not end the Run.

- A `finish` call can be in one response with other calls. It counts only when no other call of that response was refused. Otherwise its result says that the Run continues.
- The probe of 2026-11-12 qualified `tool_choice: "required"` and did not qualify `tool_choice: "none"` ([probe record](../research/agent-plan-tool-choice-probe-2026-11-12.md)). The author approved the rule of the next three bullets on 2026-11-12.
- Each request before a `finish` call that counted has `tool_choice: "required"`. Thus a text with no `finish` call cannot end a Run.
- The request after a `finish` call that counted is the closing request, and it has `tool_choice: "none"`. The route does not enforce this value.
- If the closing response holds no function call, its text is the final answer, and the Run completes. If the closing response holds a function call, the `finish` call no longer counts, each call of that response gets its result as section 3 says, and the Run continues.

> Amended by [ADR 0111](0111-end-a-run-at-the-response-with-the-finish-call-and-take-the-final-answer-from-its-argument.md) section 2 on 2026-12-04: the `finish` call carries the final answer in its argument `answer`. After a `finish` call that counted, the Run completes, and the Host sends no closing request. Each request before the last RunStep has `tool_choice: "required"`, also after a `finish` call that does not count. The request of the last RunStep is the only request with `tool_choice: "none"`.

### 5. Limits

The author approved these numbers on 2026-11-12.

| Item | Limit |
| --- | --- |
| `propose_edit` calls of one Run that the validation can refuse | 3. After the third refusal, the Host refuses each later call, and the result tells the model to end the Run and to tell the author. |
| RunSteps of one Run | 24. The request of the last RunStep has `tool_choice: "none"`. The text of its response is the final answer. The Host executes no function call of that response. A response with no text completes the Run with no result. |

A steering input that only the last RunStep or no RunStep can read gets the `conflicted` answer of a Run that ended, and the Web Client sends it as the message of the next Run ([ADR 0062](0062-make-the-exact-selection-references-of-a-message-the-working-target.md), [#1480](https://github.com/FrankQDWang/StoryOS/issues/1480)).

### 6. The panel shows each result of a Run

The author amended this section on 2026-11-13 ([#1474](https://github.com/FrankQDWang/StoryOS/issues/1474)). Before the amendment, the Host derived one kind for the public `decision` of a Run, a Proposal first, and the panel did not show the other results of the Run.

- The model decides what a Run gives. One Run can make a Proposal with `propose_edit`, record a Research Artifact with `submit_research`, and give a final answer text. The Host has no rule that selects one result kind.
- The Run read of `getAgentRun` gives `results`: each result of the Run, in the order in which the model made it. A `proposal` result is the Proposal of one `propose_edit` call that settled, with its change locations. A `research_artifact` result is the Artifact of the `submit_research` call that settled. An `answer` result is the final answer text of a completed Run, and it is the last result. The order of the calls is the RunStep position, then the position of the call in its response. Each result is there only when the Run has it. A final answer with no text gives no result. No result replaces another.
- S7-D1a3 ([#1577](https://github.com/FrankQDWang/StoryOS/issues/1577)) adds the kind `memory_write`: the action (`create`, `change`, or `delete`) and the title of the version that one settled `write_memory` call wrote, at the position of its call, with no entry identity and no entry text ([ADR 0094](0094-deliver-stage-7-with-one-project-instruction-and-agent-memory-as-typed-entries.md) section 5). A refused call and a version of background work give no result, and a `memory_write` result gives no kind of the public `decision`. The panel shows "已记住：<title>" for a create or a change and "已删除记忆：<title>" for a delete, with no control and no link.
- A read of one Model Attempt (`model_attempt_id`) has no `results`. The results belong to the Run, and that read shows one RunStep: its `decision` is the Decision of that RunStep.
- The public `decision` of the Run read stays for a client that reads one kind and for a Run in progress. The Host derives it from the same records as `results`: the last Proposal gives `prose_change` with its locations, else the Research Artifact gives `research_synthesis`, else it is the Decision of the active RunStep or the refusal of the Run. Thus `decision` names no result that `results` does not have. The panel reads `results` for each settled Run that the Host did not refuse.
- The panel shows each result in that order, each with the display of its kind. A Proposal shows the Host sentence and the change locations, and a click opens the Chapter. A Research Artifact shows the research turn of [ADR 0087](0087-record-a-research-synthesis-as-one-immutable-research-artifact.md) section 7: the sources, the summary, the claims, the citation list, and "Use this in the story" in the current turn. The final answer text shows as it is. A Run with one result shows it as before.
- A history turn of the Conversation shows the same results as the current turn. "Use this in the story" stays with the current turn, because it sends in the current Conversation.
- The panel shows the sentence for a Run with no result only for a completed Run with no Proposal, no Research Artifact, and no text. A Run that the Host refused and a Run that waits for a Tool show as before. The author gets no new control.
- A Run in which the model makes an invalid call no longer ends with a fixed sentence. The model corrects the call, or it tells the author in the final answer.

### 7. Order

This change lands before the Skill tickets of Stage 6. Its first ticket is a recorded probe of the model route for `tool_choice` with the values that section 4 needs, more than one function, parallel function calls, and a failed function output. The Skill Tools of Stage 6 are then Host Tools of the same kind.

## Considered options

- **Keep the typed reply form until Stage 6 is released.** Rejected. Stage 6 adds Tools and tests on the two ways, and the change then moves them a second time.
- **A Tool that stops the Run, for example a `propose_edit` call that ends the turn.** Rejected. Its call has no output, so the next Run cannot continue from that response, and the model does not read its own Proposal.
- **A response with no function call ends the Run.** The coordinator recommended this for the first version, because it needs no extra request. The author rejected it: a sentence that the model writes between two calls must not end the Run by accident. The author accepted the cost of one more model request in each Run.
- **A finish call that carries the final answer as its argument.** Rejected. It is again a call with no output, and the answer would stream as function arguments.
  > Amended by [ADR 0111](0111-end-a-run-at-the-response-with-the-finish-call-and-take-the-final-answer-from-its-argument.md) on 2026-12-04: this option is now the decision. The next request that names the response gives the `finish` call its empty result, and the Run Preview decodes the argument while it grows. The probe of 2026-12-04 showed a complete answer in the argument in each of 12 Runs.
- **A Tool that asks the author a question.** Rejected. The panel shows the question as text, and a Tool adds a request with no gain.
- **A fallback for a route that does not enforce `tool_choice`: the Host continues the Run one time with one Host sentence that tells the rule, and a second text with no `finish` call is the final answer.** Rejected after the probe of 2026-11-12. The route enforces `tool_choice: "required"`, and that value gives the rule that the author asked for.

## Consequences

- Each Run has two or more model requests. A Run that only answers a question had one.
- The parser of the reply form, the answer that an unparsed text becomes, the malformed reply sentence of the panel, and the refusal `tool_request_invalid` go. They went in #1463.
- These sentences are superseded when the tickets land: the bullet "One Decision" of ADR 0062, the sentences of ADR 0071 that one reply is one Agent Decision and that the reply contract keeps its shape, the reply form of ADR 0087 section 1 and the repair sentence of its section 3, the last sentence of ADR 0085 section 5, and the batch rule of the glossary entry Model Tool Request. The validation rules of these ADRs stay, and they apply to one call.
- Steering, compaction, and the recovery of an unknown Attempt work today only at the first RunStep position or have a bounded rule for a continuation ([ADR 0088](0088-recover-an-unknown-continuation-attempt-by-retrieval-and-one-bounded-successor.md)). Each Run now has more than one RunStep, so the tickets must make these paths correct at each position.
- The fake model adapter emits function calls, and each test that it drives goes through the ToolCall path.
- The output of a Host Tool call is a `tool_result` source, so each Run on the tool loop needs a grant with scope `project_writing_assistance_v3` ([ADR 0051](0051-record-the-standing-grant-scope-and-refuse-a-disclosure-outside-it.md)). A binding with an earlier scope gets new binding records at the next `createAgentRun`, and each new grant records the third scope. A Run that pins a grant with the first or second scope refuses at its closing request with `disclosure_outside_grant`.

  > Amended on 2026-11-19 ([#1682](https://github.com/FrankQDWang/StoryOS/issues/1682)): the output of a Host Tool call is not always a `tool_result` source. A settled Skill output has the class of [ADR 0089](0089-deliver-standard-skills-from-the-deployment-and-load-them-with-host-tools.md) section 3, and a settled manuscript or Agent Memory result has the class of [ADR 0095](0095-give-the-agent-the-whole-manuscript-through-host-tools-and-add-a-hybrid-search-with-pgvector-and-a-volcengine-embedding-model.md) section 6. The glossary entry **Tool Result Continuation** gives the current rule.
- The request mapping of the model route changes, so the Model Registration gets a new mapping revision ([ADR 0053](0053-continue-the-agent-plan-conversation-with-the-prior-response.md)).
- Tool Registration gets a kind for a Host Tool. The Skill Tools of Stage 6 use it.
- The External MCP Surface of [ADR 0082](0082-keep-room-for-an-external-mcp-surface.md) is not affected.

## Amendment 2026-11-14: an output for each call of a prior response

[#1502](https://github.com/FrankQDWang/StoryOS/issues/1502) adds this rule to section 5. A request that names a prior response gives exactly one `function_call_output` item for each `function_call` item of that response. No path makes a request that names a prior response with a call that has no output.

- The Host executes no call of the response of the last RunStep. When that response advances the continuation, the next request that names it gives each of its calls this output: "StoryOS did not execute this call, because the Run reached its limit of 24 RunSteps. No result is available, and this is not an empty result." That request is the first request of the next Run of the Conversation, or the compaction summary request of that Run. The first request sends the current input and then these outputs. The summary request sends these outputs and then its instruction. Both forms use only item kinds that the real route accepted before.
- A Tool item that is not a valid function call, for example the incomplete call item of a cut response, is a structural fault. The Host cannot give it an output that the real route accepted before, so its response does not advance the continuation. In the last RunStep, the text of that response is the final answer. Before the last RunStep, the response settles with no Decision and the Run ends. Before this rule, that response opened the next RunStep, and the request of that RunStep named it with no output for its call.
- A cancelled or refused Run and a recovery successor give no prior response to a later request: the next Run continues only from a completed Run, and a successor binding is used only in its own Run.

## Amendment 2026-11-14: a fourth Host Tool

[ADR 0093](0093-compact-a-run-more-than-one-time-keep-tool-results-as-stubs-and-keep-the-recent-author-messages.md) ([#1509](https://github.com/FrankQDWang/StoryOS/issues/1509)) adds the Host Tool `read_tool_result` to section 2 on the mapping `v6`. It reads a stored research result of the Run again. An AgentRun on a mapping before `v6` keeps the three Host Tools of section 2.

## Amendment 2026-11-23: the model knows the limit of RunSteps

[ADR 0103](0103-deliver-a-smaller-stage-9-with-a-plan-list-of-a-run-and-a-subrun-of-one-level-that-the-parent-waits-for.md) section 5 amends section 5 of this ADR. For each kind with more than 2 RunSteps, the instruction text of a Run gives its limit of RunSteps, and the decision request of each of the last 4 RunSteps has one sentence with the number of RunSteps that are left. The limits of the table do not change.
