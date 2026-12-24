# Close the Open Changes of a Replaced Answer at the Admission of Its Version

重新生成 of the Run **R** replaces the answer of R (ADR 0138). An open change of a replaced answer that stays open keeps its paragraphs reserved, so the new answer cannot propose for them, and the page keeps a candidate of an answer that the author replaced. So the admission of a version closes each open change of each replaced answer of the turn, in the transaction of the admission (#2404).

A Proposal is one fact of the Project, not of a Conversation. So the closure is the same for each Conversation that shows the turn, also for a branch at that turn (ADR 0140): a new version of the turn closes its open changes there too, and an Accept from the view of a branch shows in the original Conversation. The author decided that a replaced answer keeps no open change, and the coordinator decided that this holds in each Conversation that shows the turn.

## The Rule

A Run is replaced when a later version of its turn is admitted. The versions of a turn are its first version and each Run whose `version_of_run_id` is that first version (ADR 0138). One SQL fragment, `turn_versions` of `agent_run_path.rs`, gives them, and the closure and Author Undo use it. The author can ask for a version while they look at an earlier one, so the admission of a version of R replaces R, the first version, and each other version of the turn, not only R.

## The Closure

The set is each Proposal of the kind `block_edit` whose `source_run_id` is a version of the turn of R, other than the admitted version, whose head Revision has the closure `open`, and that has a pending Operation. The set is by `source_run_id` alone. It includes a derived Proposal of Undo Acceptance, which copies the source of its source, and a Proposal whose candidate a later Run changed, also a Run of a branch. It does not include a Proposal of an earlier turn that a version changed, a Reversal Proposal, or a Proposal that the author withdrew.

For each Proposal of the set, the admission sets the closure of the head Revision in place to `superseded`, with `superseding_run_id`, the admitted version. Each Operation of the Proposal that is pending and unresolved gets `reservation_state` resolved, and `resolution` stays pending. An applied or a rejected Operation does not change. The admission records no Proposal Rejection, no Withdrawal, and no Author Action: the author decided nothing about the candidate. A Withdrawal keeps the reservation, and Author Undo can open it again, so a Withdrawal does not do this work.

Migration `0017` adds the nullable column `proposal_revisions.superseding_run_id`, with a foreign key to `agent_runs` and the CHECK that a Revision has it exactly when its closure is `superseded`. A row of before the migration has no superseded closure. The runtime role updates the column with the grant of the table, as it updates `closure`.

The closure comes after each refusal of the admission and after the write of the new Run, and before the context of the new Run. So a refused version closes nothing, and each freed Block is a target of the new Run. The answer of the command gives the closed Proposals in `closed_proposal_ids` of the effect `admitted`, in the order of their identities, and an empty list for a message. The exact retry reads the list from `superseding_run_id`, each Proposal one time, in the order of the UUID values, and the payload of `agent_run_created` does not change. The open list gives the kind and the source Run of each entry, so the page can take the same set away when the request goes.

A Reversal Proposal of a replaced Run stays open with its reservation: it is a decision that waits for the author. The closure only moves an Operation from unresolved to resolved, so it cannot make a second unresolved Operation for one Block.

## Author Undo After the Admission

The admission is no Author Action, so Author Undo of an earlier action of the author can come after it. The rule is that no open change of a replaced answer comes back, and it reads the Runs, not the closure of the head:

- An Undo of an Accept of an Operation of a Proposal whose source Run is replaced takes the text back and places no Proposal, also when each Operation was accepted and the admission did not close the Proposal. The Core function `undo_acceptance_link` decides the link from the facts: the source Run replaced, the head current, a Block reserved. The author gets the outcome `compensated` with no Proposal, the present form of an Undo whose Blocks another Proposal reserves. When the Undo needs a Reversal Proposal, it places it as before.
- An Undo of a candidate edit of the author appends a Revision that keeps the closure of the head and its `superseding_run_id`, as it keeps a withdrawn head withdrawn (ADR 0069).
- An Undo of a Withdrawal of the author reads only a withdrawn head. A Proposal that the author withdrew before the admission is not in the set: its Blocks stay reserved, and its Undo opens it as before.
- An Undo of a Reject takes the Reject back and opens no Operation of a Proposal whose source Run is replaced ([ADR 0157](0157-take-a-rejection-back-in-a-new-proposal-revision.md)).

## The Readers

| Reader | With a superseded head and resolved Operations |
| --- | --- |
| `open_proposal_list` (closure `open`) | Does not give it. |
| `joinable_blocks`, `selection_references`, `create_agent_run_context`, `admitted_proposal_target`, `open_block_proposal`, the unique index of one unresolved Operation for each Block | Read only unresolved Operations, so the Block is free. |
| `agent_run_current_candidate`, `candidate_revision_target`, `author_edit_proposal` (closure `open`) | Do not give it, so no Run revises it and the author does not edit it. |
| Accept, Reject | Refuse it with `not_eligible`: the closure is not open. |
| Withdraw (author and current producer) | No effect `terminal_supersession`. |
| `get_proposal`, `prose_change_location_read` | Give the closure `superseded`, so the Run read and the Conversation read show a terminal location. |
| `command_replay`, `proposal_decision` (preserved closure) | Already accept `superseded`. Only a successful Reject writes a preserved closure. |
| `validation_history` | Reads the Validation Receipt of the time of an Acceptance, which the closure does not write. |
| `stream_proposal_generation` | The producer of a candidate can be a live Run of another Conversation. `candidate_revision_target::load` reads only an open head with an unresolved Operation, and the admission and the write of a candidate are SERIALIZABLE transactions, so a call after the closure gets `stale_candidate`. |
