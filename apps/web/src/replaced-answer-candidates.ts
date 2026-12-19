import type { ReplacedAnswer } from "./assistant-request-record.ts";

/**
 * The candidates that one 重新生成 takes off the manuscript (ADR 0139). From the click, each Proposal of a version of
 * the turn (`sourceRunIds`) that is not a Reversal Proposal is away. After the admission, only the Proposals that the
 * answer closed (`closedProposalIds`) stay away, and the others show again.
 */
export type ReplacedCandidates = { turnRunId: string; sourceRunIds: readonly string[];
  closedProposalIds?: readonly string[] };

/** The entries after one change of a 重新生成. */
export function replacedCandidates(entries: readonly ReplacedCandidates[], change: ReplacedAnswer)
  : readonly ReplacedCandidates[] {
  switch (change.kind) {
    case "start":
      return [...entries.filter((entry) => entry.turnRunId !== change.turnRunId),
        { turnRunId: change.turnRunId, sourceRunIds: change.sourceRunIds }];
    case "settled":
      return entries.map((entry) => entry.turnRunId === change.turnRunId
        ? { ...entry, closedProposalIds: change.closedProposalIds } : entry);
    // The search found the Run, so the admission closed each open change of each version of the turn (ADR 0139).
    case "found":
      return entries;
    case "ended":
      return entries.filter((entry) => entry.turnRunId !== change.turnRunId || entry.closedProposalIds !== undefined);
  }
}

/** True when an entry takes the candidates of `proposal` away. */
export function replacedAway(entries: readonly ReplacedCandidates[],
  proposal: { proposal_id: string; kind: string; source: { run_id: string } }): boolean {
  return entries.some((entry) => entry.closedProposalIds !== undefined
    ? entry.closedProposalIds.includes(proposal.proposal_id)
    : proposal.kind !== "reversal" && entry.sourceRunIds.includes(proposal.source.run_id));
}
