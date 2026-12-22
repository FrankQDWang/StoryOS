/**
 * The candidates that a click on Accept, Reject, or Withdraw took off the page before the answer of the Server
 * (ADR 0123). The display keeps the entries in its state.
 */
export type TakenAway = {
  proposalId: string;
  /** The Proposal Revision of the click, the head that the list gave, and the one that the decision read (#2541). */
  revisionIds: readonly string[];
  operationIds: readonly string[] | "*";
};

type ShownProposal = {
  proposal_id: string;
  revision_id: string;
  operations: readonly { operation_id: string; resolution: string }[];
};

/**
 * True when an entry takes this Operation of `proposal` away. An entry also takes away a later Proposal Revision of the
 * local candidate text: the save before a reject sends that text. `localRevisions` are the Proposal Revisions of the
 * local text of each Operation of the Proposal, because a Revision is of the whole Proposal.
 */
export function takenAwayAtClick(entries: readonly TakenAway[], proposal: ShownProposal, operationId: string,
  localRevisions: readonly string[]): boolean {
  return entries.some((item) => item.proposalId === proposal.proposal_id
    && (item.operationIds === "*" || item.operationIds.includes(operationId))
    && item.revisionIds.some((id) => id === proposal.revision_id
      || (localRevisions.includes(id) && localRevisions.includes(proposal.revision_id))));
}

/**
 * True when an entry is there for `proposal` and each pending Operation of it is away. Then its status tells nothing
 * about a candidate on the page.
 */
export function proposalTakenAway(entries: readonly TakenAway[], proposal: ShownProposal,
  away: (operationId: string) => boolean): boolean {
  return entries.some((item) => item.proposalId === proposal.proposal_id)
    && proposal.operations.every((item) => item.resolution !== "pending" || away(item.operation_id));
}

/** The entries after the answer of a call to `proposalId`. */
export function endTakenAway(entries: readonly TakenAway[], proposalId: string): readonly TakenAway[] {
  return entries.some((item) => item.proposalId === proposalId)
    ? entries.filter((item) => item.proposalId !== proposalId) : entries;
}
