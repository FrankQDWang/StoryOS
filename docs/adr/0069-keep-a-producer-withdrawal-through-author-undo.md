# Keep a Producer Withdrawal Through Author Undo

The ticket [Keep a Producer Withdrawal When Author Undo Restores a Proposal](https://github.com/FrankQDWang/StoryOS/issues/1252) owns this ADR. It adds one rule to the Proposal Compensations of [ADR 0068](0068-prove-the-target-of-a-proposal-author-undo-through-the-compensation-lineage-of-the-proposal-head.md). The ticket [Close the Gaps in the Undo and Reopen of a Withdrawal](https://github.com/FrankQDWang/StoryOS/issues/1261) amended it on 2026-10-31.

## Context

The current producer of a Proposal can withdraw it (`current_producer_withdrawal`). This Withdrawal changes the closure of the head Revision to `withdrawn` in place. It writes no Author Action, so Author Undo cannot compensate it.

Example: the author makes candidate edit E1. Then the producer withdraws the Proposal. Then the author uses Undo on E1. The Compensation appended a Revision with the closure `open`, so the Proposal was open again. Thus Author Undo changed a decision of the producer, and no record showed it. The Compensations of a Replan and of a reopen of rejected Operations did the same, because they copy the closure `open` of the source Revision.

Only the HTTP route sends a producer Withdrawal today. No Web control and no AgentRun code sends it.

On 2026-10-22 the author decided: Author Undo reverses only the effects of the author. A producer Withdrawal is not an author action, so Author Undo keeps it. The Undo restores the content, and the Proposal stays `withdrawn`.

## Decision

- **Kept closure.** The Compensation of a candidate edit keeps a `withdrawn` head. It writes the closure `withdrawn` when the current head is `withdrawn`. Otherwise it writes the closure `open`.
- **Restored content.** The content, the Operations, and the base are restored as ADR 0068 tells. The Undo of an earlier action continues as usual.
- **Why the head closure is sufficient.** Author Undo reverses the newest action first. Thus when this Compensation runs, only a producer Withdrawal can explain a `withdrawn` head:
  - An author Withdrawal is a Forward action. Its Undo comes first. That Compensation appends an `open` Revision.
  - The Undo of an Acceptance does not reopen a `withdrawn` head. It makes a derived Proposal.
  - The head can be a Revision that this rule kept `withdrawn`.
- **No evidence walk for the kept closure of this Compensation.** The head closure is sufficient for it, and it is the safe result: a `withdrawn` head that no record explains also stays `withdrawn`.
- **Storage.** No new record. No trigger examines the closure of an appended Proposal Revision. The trigger branch of migration 0096 examines only the recorded Revision and its parent.

## Considered options

- **Walk to the producer Withdrawal record for the kept closure.** Rejected for the reasons in "No evidence walk for the kept closure".
- **Write a new Withdrawal record for the kept closure.** Rejected: the client does not know the new event. Also, a Withdrawal record with an Undo Receipt mixes two producers.
- **Make the Undo a Barrier when the head is withdrawn.** Rejected: the author decided that the Undo restores the content.

## Consequences

- The adapter tests in `command_sequence_tests/producer_withdrawal_undo_tests.rs` prove the kept closure for the Compensation of a candidate edit and for the Undo of an earlier edit.
- Amendment (2026-10-26): the ticket [Decide Which Producer Can Withdraw a Proposal](https://github.com/FrankQDWang/StoryOS/issues/1262) closed a question that this ADR left open. The state machine let only the producer of the current Proposal Revision withdraw it, but the code compares the producer of the Proposal. The author decided that the producer of the Proposal can withdraw it, as the code does. The state machine and the glossary now say this. Thus the producer can withdraw a Revision that the author wrote, and the chains of this ADR can occur. The rule of this ADR is necessary, not only a defense.
