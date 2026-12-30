# Prove the Target of Author Undo Through the Compensation Lineage of the Chapter Head

A Compensation writes a new Revision with the restored content, so after one Author Undo the head was not the Revision of the next action to undo, and the second Undo in a row failed. Author Undo now walks from the head through the recorded Compensations, and it takes the latest open action back only when the walk reaches the Revision that this action wrote. The rule is the same for the head of a Chapter and for the head of a Proposal. The walk also passes a Revision that put suggestions back for a version of a turn ([ADR 0139](0139-close-the-open-changes-of-a-replaced-answer-at-the-admission-of-its-version.md)), but no Revision of the Agent. A head that the records cannot explain does not prove a target.

## Considered options

- Compare the content of the head with the Revision of the action. Rejected: this is an inference from content, and it accepts a head from any source.
- Move the head back to the old Revision. Rejected: a Compensation must not make an old Revision identity current again.
- Append the Compensation of a Proposal to its source Revision. Rejected: the Proposal history gets a branch.
- Prove the walk in a trigger, or record the Compensation on each Revision. Rejected: a trigger is a second copy of the rule, and the Receipts already record the two Revisions.
