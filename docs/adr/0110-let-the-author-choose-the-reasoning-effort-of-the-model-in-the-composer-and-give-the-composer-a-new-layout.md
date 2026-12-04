---
status: accepted
---

# Let the Author Choose the Reasoning Effort of the Model in the Composer, and Give the Composer a New Layout

The author decided this on 2026-12-01 in conversation, after the display of the text while a Run works ([ADR 0109](0109-show-the-text-that-the-model-writes-in-the-assistant-panel-while-a-run-works.md)). The author selected "find why the assistant takes so long" as the next work, approved one live trial, and then decided the items of sections 1 and 4 that this ADR marks as decisions of the author. The coordinator decided the other items.

## Context

- **The time of a request is the output of the model.** 466 recorded requests of 2026-11-14 to 2026-11-23 give 4.3 s plus 19.9 s for each 1,000 output tokens. The size of the input adds less than 1 s for each 10,000 tokens. In the requests with a Tool call, the arguments are at most 14% of the output tokens. The rest is reasoning.
- **StoryOS sends no reasoning field.** The route documentation gives the default effort `high` for `doubao-seed-2-1-pro-260915`. It gives four different efforts for this model: `minimal` (no reasoning), `low`, `medium`, and `high`.
- **The trial of 2026-12-01.** 48 live requests on a trial branch that is not merged (tag `evidence/thinking-effort-trial-2026-12-01`). The Agent Plan route accepts `reasoning.effort` and returns the value that it used. A rewrite of one paragraph took 65.8 s with no field, 26.3 s with `low`, and 16.8 s with `minimal`. A continuation of three paragraphs took 66.0 s with no field and 15.6 s with `minimal`. A question and a small change took 9 to 17 s at each level. The trial did not measure `medium`.
- **The judgement of the author.** The author read the texts of the three levels with no level names. The author said that each text is poor, that the cause is the model and the prompt and not the effort, and that StoryOS must not fix one level.
- **A refused Run.** With `low`, two of five Runs had a response with text and no function call although the request had `tool_choice: "required"`. One of them ended `refused`: [A Text Response With No Call After a Settled ToolCall Makes the Next Request Empty, and the Run Ends Refused](https://github.com/FrankQDWang/StoryOS/issues/2029). The same refusal occurred one time on 2026-11-21 with no field.
- **The composer today.** The send button is grey when it can send and when it cannot. The bottom row has only that button. A selected Skill shows as `$name ×`. The placeholder speaks only of a change of the Chapter. While a Run works, the pause control is a square, which looks like a stop control, next to the control `停止`.
- **Code facts (`main` `f60e5fb0`).** The create AgentRun request has the optional field `skill_selections`, which was added with no new schema version. The request route of each model request reads the AgentRun row. The current Agent Plan Registration is `fa30` with the mapping `v16`. No Registration has a name for the author, and no public read gives a model name. The read of the Project assistance gives the Registration revision of the Project.

## Decision

### 1. The Reasoning Effort of a Run

- **The values are the values of the model.** The author decided this: StoryOS shows the efforts that the model itself has, and StoryOS does not put its own levels over them. The Model Capability Profile of a Registration lists the Reasoning Effort values of its model and one default value.
- **The default is `medium`.** The author decided this for the current model. The default is a value of the list.
- **The choice goes with the message.** The create AgentRun request gets the optional field `reasoning_effort`. Without the field, the Run has the default value of its Registration. Admission refuses a value that the profile does not list.
- **A Run has one effort.** StoryOS records the effort with the AgentRun at admission, and it does not change. Each model request of the Run, also the closing request, has `reasoning.effort` with that value. A guidance message to a Run that works does not change the effort.
- **A Subrun** has the effort of its parent Run.
- **The background Runs.** The author decided this: the requests of the background Runs (Memory capture, Memory consolidation, and the intent pass) have the default value of their Registration. Thus they have `medium` and no longer the default `high` of the model.
- **A compaction.** The summary request of a compaction has the effort of its Run.
- **The probe** does not change. It has no `reasoning` field.
- **A later Run of the same Project Conversation can have another effort.** The live check of section 6 shows if the route accepts this in a continuation from a prior response. If the route refuses it, this ADR gets an amendment before the Web tickets merge.

### 2. The Registration and the mapping

- The request form changes, so the Agent Plan mapping becomes `v17`, and the Registration gets a new revision ([ADR 0093](0093-compact-a-run-more-than-one-time-keep-tool-results-as-stubs-and-keep-the-recent-author-messages.md) section 3, [ADR 0059](0059-pin-a-dated-provider-model-version-in-each-model-registration.md)). The later tickets of this specification change `v17` on the integration branch and keep that Registration, by the rule of ADR 0093 section 3.
- **The new Registration replaces the earlier one.** The coordinator decided this on 2026-12-01, on a question of [#2029](https://github.com/FrankQDWang/StoryOS/issues/2029). The new head Registration is `018f0000-0000-7001-8000-00000000fa31` with the mapping `v17`, and the code removes `fa30` and the mapping `v16`. This is an exception to "The rule for later" of [ADR 0097](0097-keep-only-the-current-model-registrations-and-request-mapping-in-the-code.md), and the first change of the Registration on a database that holds data. The reason: the head Registration is one for the adapter, so a kept `fa30` serves only a Run that continues between the installation and the first admission on `fa31`. A Run that pinned `fa30` refuses before dispatch: with `model_registration_unknown` while `fa30` is still the head, with `model_registration_drift` after an admission in another Project makes `fa31` the head, and with `model_use_binding_stale` after its own Project binds `fa31`. A Project Conversation from before the upgrade continues: the first Run on `fa31` starts a new transport and sends the earlier turns from the Host records ([ADR 0102](0102-send-the-earlier-turns-of-a-project-conversation-from-the-host-records-when-a-request-has-no-prior-response.md)).
- A Registration gets a display name of its model for the author. The display name of the current model is `doubao-seed-2.1-pro`.
- The profile of the current model lists `minimal`, `low`, `medium`, and `high`, with the default `medium`. The Registration of the fake destination lists the same values, so that the tests use the same form.
- **The fake Registration also changes.** Its profile now lists the values, and the insert of a Registration keeps a stored row with its earlier profile. So the Registration `018f0000-0000-7001-8000-00000000fa32` of the fake destination replaces `fa18` in the code, with the same exception and the same refusals as `fa30`. Only test and development databases bind the fake destination ([#2031](https://github.com/FrankQDWang/StoryOS/issues/2031)).

### 3. The read for the composer

The read of the Project assistance gives the display name of the model of the Project, its Reasoning Effort values in the order of the profile, and the default value. StoryOS adds no new read.

### 4. The composer

The author selected this layout from three drawn options, and asked for a real new design of the composer.

- **One choice button.** The bottom row of the composer has one quiet button at its left end. It shows the display name of the model and the effort, for example `doubao-seed-2.1-pro · 中`.
- **The menu.** A click opens a menu directly above the composer, with the width of the composer, at the place of the Skill list. The author asked that the menu stays at the composer. The menu has the section `模型` with the model of the Project and the section `思考强度` with one line for each value of the profile. The Web client shows `minimal` as `关闭`, `low` as `低`, `medium` as `中`, and `high` as `高`. For a value with no label, it shows the value text. A click on a value, a click outside the menu, or the Escape key closes the menu.
- **The model section has one line.** A choice between models is not in this ADR (section 7).
- **The choice stays.** The author decided this: the Web client keeps the last effort that the author selected for each Project in the browser. With no kept value, or with a kept value that the profile no longer lists, the button shows the default.
- **The send button.** It is a dark filled circle when the composer can send, and a light circle with a border when it cannot.
- **The Run controls.** The functions do not change: the author can pause a Run, cancel it, and send a guidance message. While a Run works and the field is empty, the round button shows a pause symbol of two bars, not a square. The control `停止` stays a text button.
- **The labels.** A reference and a selected Skill are labels of one look. A selected Skill has a small Skill symbol and its name, with no `$`.
- **The placeholder** is `给写作助手发消息…`.
- StoryOS adds no other control to the composer.

### 5. A response with text and no function call

This section amends [ADR 0085](0085-reenter-each-settled-tool-result-through-context-assembly.md) section 3 and [ADR 0091](0091-replace-the-typed-reply-form-with-host-tools-and-end-each-run-with-an-explicit-finish-call.md) section 4. The coordinator proposed it after the trial, and the author approved it on 2026-12-01.

- The rule of ADR 0091 stays: a text with no earlier `finish` call that counted does not end the Run.
- The route does not enforce `tool_choice: "required"` for each response. Thus the Host handles a response with text and no function call before a `finish` call that counted.
- The request after such a response is never empty. Its input is one Host sentence, after the current input when that input replaced the earlier input. The sentence says that the last response had no function call, that the author does not see its text, and that the model must call a Tool, or call `finish` and then write the final answer.
- In the last RunStep, the sentence has only the two facts, because the instructions of that request give the one action that is left (amended on 2026-12-02 by #2050).
- The Host does not send the full author request again after such a response.
- The limit of 24 RunSteps of a Run stays the stop of a model that does not follow the sentence.

> Amended by [ADR 0111](0111-end-a-run-at-the-response-with-the-finish-call-and-take-the-final-answer-from-its-argument.md) section 8 on 2026-12-04: the sentence tells the model to call a Tool, or to call `finish` with the complete final answer, because no request comes after the result of `finish`.

### 6. Live check and installation

- One ticket after the first slice that sends `reasoning.effort` runs the live check on the real route: one Run with each of the four values, two Runs with different values in one Project Conversation, one Run with a Subrun, and one background Run of each kind. It records the time of each Run and the reported output tokens. (Amended on 2026-12-01 with the record of #2035: the first text required the reported reasoning tokens, but the product keeps no count of them. The output tokens include the reasoning tokens.) It makes no new calibration of the Memory entries: it shows that each background Run settles with a valid result.
- The installation on the personal instance is the first change of the Registration on a database that holds Conversations of the author. The rehearsal of the upgrade continues a Project Conversation from before the upgrade with one new Run.
- Before the upgrade, the installation does the check of ADR 0097: a read shows that no Run that can continue (queued, paused, or working) exists on the instance. The code has no check for this (section 2).

### 7. Not in this ADR

- **A choice between models.** The Model Route Override stays deferred ([ADR 0103](0103-deliver-a-smaller-stage-9-with-a-plan-list-of-a-run-and-a-subrun-of-one-level-that-the-parent-waits-for.md)). A second model needs the Host-held conversation record for a Provider without Server-side state ([ADR 0102](0102-send-the-earlier-turns-of-a-project-conversation-from-the-host-records-when-a-request-has-no-prior-response.md)) and a decision of the author on the Provider. The menu of section 4 has the place for it.
- A shorter end of a Run (the `finish` call and the closing request are two model requests). Delivered on 2026-12-04 by [ADR 0111](0111-end-a-run-at-the-response-with-the-finish-call-and-take-the-final-answer-from-its-argument.md): the Run ends at the response with the `finish` call.
- The display of the work of the model before it writes text.
- A setting of the effort in the Project settings.

## Considered options

- **StoryOS levels over the model values, for example "fast" and "deep".** The coordinator proposed two levels. The author rejected them: the effort of the model shows as the model has it.
- **No change of the background Runs.** The coordinator recommended it as the smallest change. The author selected `medium` for them.
- **No kept choice, with the default at each open of a Project.** The author selected the kept choice.
- **A fixed lower effort for each Run with no choice.** Rejected by the author: the user selects the model and the effort.
- **The choice in the Project settings page.** Not selected: the author does not see it while writing, and a change needs a visit of another page.
- **Two buttons, one for the model and one for the effort.** Drawn as option 乙. Not selected: the panel is about 390 px wide, and one button leaves the row quiet.
- **The choice in a line below the composer.** Drawn as option 丙. Not selected: the line looks like a note and not like a control.
- **The default `high` of the model.** The author selected `medium`.
- **For section 5: the fallback that ADR 0091 rejected** (one Host sentence, and a second text is the final answer). Not selected: a second text must not end the Run by accident, which is the reason of the author for the `finish` rule.

## Consequences

- A Run of the author with no choice and each background Run have the effort `medium` and no longer the default `high` of the model. The time and the text of such a Run can change, also the text of a Memory entry and of a character file. The live check measures the time.
- With `minimal`, about one half of the time of a Run is the `finish` request and the closing request. Section 7 leaves this for a later decision.
- The author can select `low` or `minimal`. The trial shows responses with text and no function call with `low`. Section 5 keeps such a Run from a refusal, but the Run can use more requests.
- Each test that names the mapping `v16` or the Registration `fa30` changes.
- The create AgentRun request, the read of the Project assistance, and the generated contracts change. The AgentRun record gets the effort, which needs a migration.
