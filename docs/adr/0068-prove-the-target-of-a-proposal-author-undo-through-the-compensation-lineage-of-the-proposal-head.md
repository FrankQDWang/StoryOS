# Prove the Target of a Proposal Author Undo Through the Compensation Lineage of the Proposal Head

The Compensation of a candidate edit or of an author Withdrawal found its source only when the Proposal head was the Revision of the source action, so after one Undo the Undo of an earlier candidate edit gave `barrier`. Author Undo of these actions now finds its target among the Proposal Head Lineage Revisions of the current head, not only at the head itself, as prose Undo does with the Chapter Head (ADR 0067). The walk uses only existing records, for example the appended Revision and its parent in the Undo Receipt payload of a Proposal Compensation, so it needs no new column and does not compare text.

## Considered options

- Prove the lineage in a trigger. Rejected, because a recursive walk in a trigger function adds a second copy of the lineage rule and a cost to each Undo Receipt write. For the Compensation of a candidate edit, the trigger `require_proposal_compensation_identity` proves only that the Undo Receipt payload and the appended Revision agree and stay in one Proposal, and the adapter walk and the head compare-and-set in the same Serializable transaction prove the rest.
- Record the writer Compensation on each Proposal Revision. Rejected, because the Undo Receipt payload already records the two Revision ids, and a new column adds a backfill and a change to the archive export.
- Append the Compensation to the source Revision. Rejected, because the Proposal history gets a branch, and the head compare-and-set becomes complex.

## Consequences

- A save of a candidate that takes back what it names is a Compensation too, with no such payload. The walk finds its Revision in the Receipt itself ([ADR 0154](0154-let-a-save-of-a-candidate-take-back-what-it-names.md)).
