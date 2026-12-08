# Keep a Producer Withdrawal Through Author Undo

A Withdrawal by the producer of a Proposal changes the closure of the head Revision to `withdrawn` in place and writes no Author Action, so the Author Undo of an earlier candidate edit appended an `open` Revision and opened the Proposal again with no record of the change. The Compensation of a candidate edit now writes the closure `withdrawn` when the current head is `withdrawn`, and it still restores the content, because Author Undo reverses only the effects of the author. The head closure is sufficient evidence, because Author Undo reverses the newest author action first, and a `withdrawn` head that no record explains also stays `withdrawn`, which is the safe result.

## Considered options

- Walk to the producer Withdrawal record. Rejected, because an author Withdrawal is undone before an earlier candidate edit and writes `open`, and the Undo of an Acceptance does not reopen a `withdrawn` head. Thus only a producer Withdrawal, or an earlier Compensation that this rule kept `withdrawn`, can give a `withdrawn` head at this Compensation.
- Write a new Withdrawal record for the kept closure. Rejected, because the client does not know the new event, and a Withdrawal record with an Undo Receipt mixes two producers.
- Make the Undo a Barrier when the head is `withdrawn`. Rejected by the author, because the Undo restores the content.
