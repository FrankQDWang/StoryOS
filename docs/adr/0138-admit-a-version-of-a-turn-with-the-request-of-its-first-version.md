# Admit a Version of a Turn With the Request of Its First Version

重新生成 asks for a second answer to the last turn of a path, and a message can name the Run that it comes after (#2403). Both are forms of `createAgentRun`, with no new command kind and no new route: the command sequence, the Command Challenge, the exact retry, the Activity event `agent_run_created`, and the answer stay those of a message. `createAgentRun` has no Author Action, so Author Undo does not take a version back.

## The Request

The Conversation selection gets the kind `version` with `conversation_id` and `run_id` (the Run **R**). A request of this kind has no `author_message`, no `working_target`, and no `skill_selections`; it can have `reasoning_effort`. A request of the kind `new` or `existing` has `author_message` and `working_target`. Each other combination gets the present answer of an invalid request shape (422 `invalid_request_shape`). The selection `existing` gets the optional `after_run_id`, and the selection `new` has no other field. The three new fields can be absent, and a `null` value is an invalid shape. A request of before this change has the same bytes and the same digest. The fields are optional on the wire, so the generated schema and the TypeScript type permit forms that the Server refuses: the Server owns the rule of the form. The store gets each named identity in the canonical form of the Server, and the digest stays on the request as the author sent it.

The Server reads the message, the Working Target, and the Skill selections of a version from the stored command payload of the admission of the first version of the turn of R (`author_command_admissions.command_payload`). It does not read them from the Context Assembly of R, and it does not send the steering inputs of R again. Each stored payload is the request of its admission, which the contract of its time read. The contract since then removed no field of the request and refuses no value that it wrote, so the present contract reads each stored payload. A payload that it cannot read gives 422 `turn_request_unreadable`, not a 500. The admission of a Run and its payload do not change, so the Server reads the payload before the lock of the Project. Then the admission checks the place of R again under the lock.

The version then goes through the admission of a message with these inputs. So a Chapter that is no longer current gets `invalid_chapter_join`, and a Skill that the deployment no longer offers gets `skill_selection_unavailable`. A Working Target with no text at the admission is different. A Selection Reference with no selected text (its base revision is not the head of its Chapter, or its candidate is gone; a reference to a removal Operation does not count, ADR 0116), or a passage target whose base revision is not the head of its Chapter or one of whose Blocks is not in that head, blocks the context of the Run (`WorkingTargetRevisionUnavailable`), and the Host refuses each such Run before a model request (`blocked_context`). An admitted version would so be a failed version, and the admission of a version closes the open changes of R (#2404). So the admission refuses such a version before Admission with 422 `working_target_unavailable`, and no Run is written. The fact comes from the resolution of the assembly of the Working Target (`selection_references::resolve`, `passage_collection::load_passage`), so there is one rule. A message with the same Working Target does not change: it is admitted, and the Host refuses it.

## The Place

The store writer gets the place of the Run (`RunPlace`): after the newest Run, after a named Run, or a version of the turn of a named Run. The type has no form with no Run before it and no first version, so only the first Run of a new Conversation has the two path columns of ADR 0137 null. A version has the Run before R (the rule of ADR 0137) and the first version of the turn of R (`version_of_run_id` of R, or R). So a version of a version joins the same turn, and the Conversation read lists it with the other versions.

The adapter reads each fact apart from the others, and Core (`create_agent_run`) gives the one order of the refusals of a message and of a version:

| Order | Fact | Answer |
| --- | --- | --- |
| 1 | The Project assistance is off, or the deployment has no model destination. | 422 `assistance_unavailable` |
| 2 | The named Conversation does not exist. | 404 `resource_unavailable` |
| 3 | The named Run is not a Run of the author in the named Conversation. | 422 `run_not_in_conversation` |
| 4 | A Run of the Conversation comes after the named Run: a Run of the Conversation names it as the Run before it, or for a row of before migration 0016, a later row of the old form comes after it. A branch at the named Run is in another Conversation, so it does not count. | 409 `run_has_following_turn` |
| 5 | The Chapter of the request is not the current Chapter. | 422 `invalid_chapter_join` |
| 6 | A Run of the Conversation is live, or the new `run_id` is not above each Run of the Conversation and the named Run (ADR 0137). | 422 `conversation_busy` |
| 7 | The deployment does not offer a selected Skill. | 422 `skill_selection_unavailable` |
| 8 | A version only: its Working Target has a reference or a passage with no text at the admission. | 422 `working_target_unavailable` |

409 `run_has_following_turn` is the one answer for "that Run got a following turn", for a message and for a version, also when the following turn is in work or another Chapter is open: the page reads the Conversation again. Three answers change for a request of before this change. A missing Conversation with another open Chapter gets 404, not `invalid_chapter_join`. A `conversation_id` of an existing Conversation that is not in the canonical form comes back in the canonical form. A `urn:uuid:` `conversation_id` is admitted; before, it got 503. A message with no `after_run_id` comes after the newest Run, as before.

The first version of the turn of R is R or a Run before it in the Conversation, and the Run before R has a smaller `run_id`. For a version of the first Run of a branch, the Run before R is the branch point in another Conversation. So the order rule also keeps each insert below the checks of migration 0016.

## The Prior Response

A version continues the response that the request of R continued, or none. The prior response of a Run is that of the nearest completed Run before it on its path in the same Conversation, and a version has the Run before R. So it does not get R, and the earlier turns that it sends, when it sends them, end before the turn of R. One difference: the first Run of a branch sends no earlier turns today, and its version sends the turns of the path up to its branch point, with the branch point Run. #2405 gives the first message of a branch.

## Considered Options

- **A new command kind.** It needs seven closed lists in SQL and about 21 places in Rust and the contract (migration `0013`), and it gives the same sequence, the same Activity event, and the same answer.
- **Read the inputs from the Context Assembly of R.** The Context Assembly has the resolved targets and not the request, and it has the steering inputs of R.
- **Send the inputs of R from the page again.** The page then must keep each request, and a page that has lost it cannot make a version.
