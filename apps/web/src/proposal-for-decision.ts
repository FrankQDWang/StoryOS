import type { BlockProposalInspect } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { DecisionTarget } from "./block-proposal-decoration.ts";

/**
 * The check of the Proposal that a decision read (#2541, ADR 0123). It gives `read` for the command, or `undefined` when
 * `read` is not the thing that the author decided on. `shown` is the Proposal on the page at the click, and `permitted`
 * tells if the control of the click is available for an Operation of `read`.
 */
export function proposalForDecision({ target, shown, read, permitted }: {
  target: Pick<DecisionTarget, "operationId" | "operationIds" | "texts">;
  shown: BlockProposalInspect;
  read: BlockProposalInspect;
  permitted: (operation: BlockProposalInspect["operations"][number]) => boolean;
}): BlockProposalInspect | undefined {
  const covered = target.operationIds ?? [target.operationId];
  const pending = read.operations.filter((item) => item.resolution === "pending");
  // A Growth of a Proposal with independent Operations makes it atomic.
  if (read.closure !== "open" || read.bundle_policy !== shown.bundle_policy
    || (target.operationIds !== undefined && pending.length !== covered.length)) return undefined;
  const same = covered.every((id) => {
    const before = shown.operations.find((item) => item.operation_id === id);
    const now = pending.find((item) => item.operation_id === id);
    return before !== undefined && now !== undefined && permitted(now)
      && now.candidate_text === (target.texts?.[id] ?? before.candidate_text)
      && now.operation_kind === before.operation_kind && now.manuscript_block_id === before.manuscript_block_id;
  });
  return same ? read : undefined;
}
