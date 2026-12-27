import type { AcceptProposalRefusalReason, BlockProposalInspect }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { recoveryStatus } from "./proposal-recovery-surface.ts";
import { useReadOnlyTab } from "./read-only-line.tsx";

/** The Core refusal of the latest Acceptance of a Proposal Revision on this page. */
export type AcceptanceRefusalStatus = { revisionId: string; reason: AcceptProposalRefusalReason };

export function refusalText(refusal: AcceptanceRefusalStatus): string {
  return refusal.reason === "missing_target" ? "目标段落已不在本章中，接受未生效。拒绝会关闭此候选。"
    : refusal.reason === "chapter_too_large" ? "这一章已经太长，这次接受没有执行，候选文字仍保留。请把一部分内容放到新的一章。"
      : "此次接受已被拒绝，候选文字仍保留。";
}

const COPIED_SENTENCE = "已复制候选文字。";

export function ProposalDecisionStatus({ proposalId, proposal, reload, sessionOpen, away, accepted, copied,
  acceptanceRefusal, refusedClick }: {
  proposalId: string;
  proposal: BlockProposalInspect | undefined;
  /** The message to reload after an applied Acceptance whose reopen failed. It shows before each other status. */
  reload: string | undefined;
  sessionOpen: boolean;
  /**
   * A click on Accept, Reject, or Withdraw took each pending candidate of the Proposal away (ADR 0123). Then the status
   * shows only the reload sentence or the sentence of the Accept.
   */
  away: boolean;
  /** An Acceptance shows its accepted form until the install of the new state (ADR 0123). */
  accepted: boolean;
  /** The author copied the candidate. */
  copied: boolean;
  /** Only a refusal of the current Proposal Revision. */
  acceptanceRefusal: AcceptanceRefusalStatus | undefined;
  /**
   * The sentence of a refused click on Accept, Reject, or Withdraw, of a decision that did not apply, or of a failed copy
   * (#2190). It shows after the status of a condition that is still true, or alone.
   */
  refusedClick: string | undefined;
}) {
  // The line above the title already tells why a read-only tab takes no decision.
  const readOnly = useReadOnlyTab();
  // The sentence of the last click takes the place of the result of an earlier decision (#2541).
  const clicked = refusedClick !== undefined;
  const refusal = acceptanceRefusal === undefined || clicked ? undefined : refusalText(acceptanceRefusal);
  const settled = proposal !== undefined && proposal.operations.every((operation) => operation.resolution !== "pending");
  const message = reload ?? (away ? accepted ? "已接受，正文已更新。" : undefined
    : settled ? undefined
      : (proposal === undefined ? refusedClick
        // The size refusal of this Acceptance shows before an earlier recovery state (ADR 0136).
        : [(acceptanceRefusal?.reason === "chapter_too_large" ? refusal : undefined)
          ?? recoveryStatus(proposal, readOnly || sessionOpen, clicked) ?? refusal, refusedClick]
          .filter((part) => part !== undefined).join("") || undefined) ?? (copied ? COPIED_SENTENCE : undefined));
  if (message === undefined) return null;
  return (
    <p data-proposal-decision={proposalId} role="status">
      {message}
      {copied && !away && message !== COPIED_SENTENCE ? <span>{COPIED_SENTENCE}</span> : null}
    </p>
  );
}
