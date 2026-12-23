import type { AcceptProposalRefusalReason, BlockProposalInspect }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { recoveryStatus, type SessionPosture } from "./proposal-recovery-surface.ts";
import { NO_EFFECT_PROBLEM_CODES } from "./proposal-card-controls.ts";

/** The Core refusal of the latest Acceptance of a Proposal Revision. `earlier` marks a refusal that the Local Edit Journal kept from an earlier page. */
export type AcceptanceRefusalStatus = { revisionId: string; reason: AcceptProposalRefusalReason; earlier: boolean };

export function refusalText(refusal: AcceptanceRefusalStatus): string {
  return refusal.reason === "missing_target" ? "目标段落已不在本章中，接受未生效。拒绝会关闭此候选。"
    : refusal.reason === "chapter_too_large" ? "这一章已经太长，这次接受没有执行，候选文字仍保留。请把一部分内容放到新的一章。"
      : `${refusal.earlier ? "上次" : "此次"}接受已被拒绝，候选文字仍保留。`;
}

/** The status while a decision waits after a 429 of its Command Challenge (#2188). */
export const WAIT_MESSAGE = "操作有些频繁，稍等片刻会自动继续。";

export function ProposalDecisionStatus({
  proposalId, proposal, reload, waiting, problem, rejectionResult, sessionOpen, sessionBlocked,
  pendingRejection, pendingWithdraw, pendingAcceptance, away, accepted, decisionMessage, acceptanceRefusal,
  refusedClick, acceptanceChecked, retryDisabled, onRetryPending, onRetryRejection, onRetryWithdraw,
}: {
  proposalId: string;
  proposal: BlockProposalInspect | undefined;
  /** The message to reload after an applied Acceptance whose reopen failed. It shows before each other status. */
  reload: string | undefined;
  /** A decision of this Proposal waits after a 429 of its Command Challenge (#2188). It shows after `reload`. */
  waiting: boolean;
  problem: { status: number; code: string; message: string } | undefined;
  rejectionResult: "resolved" | "conflicted" | "refused" | "pre_admission_problem" | undefined;
  sessionOpen: boolean;
  sessionBlocked: boolean;
  pendingRejection: boolean;
  pendingWithdraw: boolean;
  pendingAcceptance: boolean;
  /**
   * A click on Accept, Reject, or Withdraw took each pending candidate of the Proposal away (ADR 0123). Then the status
   * shows only the reload sentence, the sentence of a wait, the sentence of the Accept, or the sentence of the text check.
   */
  away: boolean;
  /** An Acceptance shows its accepted form until the install of the new state (ADR 0123). It shows after a wait. */
  accepted: boolean;
  decisionMessage: string | undefined;
  /** Only a refusal of the current Proposal Revision. */
  acceptanceRefusal: AcceptanceRefusalStatus | undefined;
  /**
   * The sentence of a refused click on Accept, Reject, or Withdraw, or of a failed copy (#2190). It shows after the
   * status of a condition that is still true, or alone.
   */
  refusedClick: string | undefined;
  acceptanceChecked: boolean;
  retryDisabled: boolean;
  onRetryPending: () => void;
  onRetryRejection: () => void;
  onRetryWithdraw: () => void;
}) {
  const posture: SessionPosture = !sessionOpen ? "closed" : sessionBlocked ? "blocked" : "current";
  // An Acceptance problem that proves the request did nothing. It shows only while its record is the latest decision
  // record of the Proposal, and then before the result of an earlier Rejection (#2183 rule 4).
  const noEffect = problem !== undefined && NO_EFFECT_PROBLEM_CODES.includes(problem.code);
  // The sentence of the last click takes the place of the result of an earlier decision (#2541).
  const clicked = refusedClick !== undefined;
  if (away) {
    const shown = reload ?? (waiting ? WAIT_MESSAGE : undefined) ?? (accepted ? "已接受，正文已更新。" : undefined)
      ?? (!acceptanceChecked && proposal !== undefined
        && proposal.operations.every((operation) => operation.resolution !== "pending") ? "正在同步正文。" : undefined);
    return shown === undefined ? null : <p data-proposal-decision={proposalId} role="status">{shown}</p>;
  }
  const message = reload ?? (waiting ? WAIT_MESSAGE : undefined) ?? (pendingRejection
    ? "拒绝结果尚未确认。请重试同一操作。"
    : rejectionResult === "conflicted" && !noEffect && !clicked ? "正文已变化，拒绝结果请检查。"
      : (rejectionResult === "refused" || rejectionResult === "pre_admission_problem") && !noEffect && !clicked
        ? "此次拒绝未生效，请检查当前候选文字。"
        : pendingWithdraw
          ? "撤回结果尚未确认。请重试同一操作。"
          : noEffect && !clicked
            ? "上次接受请求已被拒绝，候选文字仍保留。"
            : pendingAcceptance
              ? proposal?.operation_resolution === "applied"
                ? "正文已变化；此次接受结果尚未确认。请重试同一操作。"
                : decisionMessage ?? "接受结果尚未确认。请重试同一操作。"
              : proposal !== undefined && proposal.operations.every(operation => operation.resolution !== "pending")
                ? !acceptanceChecked ? "正在同步正文。"
                  : decisionMessage?.includes("请刷新") ? decisionMessage : undefined
                : proposal === undefined ? decisionMessage
                  // The size refusal of this Acceptance shows before an earlier recovery state (ADR 0136).
                  : [(acceptanceRefusal?.reason === "chapter_too_large" && !acceptanceRefusal.earlier
                    && !clicked ? refusalText(acceptanceRefusal) : undefined) ?? recoveryStatus(proposal, posture, clicked)
                    ?? (acceptanceRefusal === undefined || clicked ? undefined : refusalText(acceptanceRefusal)),
                  refusedClick]
                    .filter((part) => part !== undefined).join("") || undefined);
  if (message === undefined) return null;
  return (
    <p data-proposal-decision={proposalId} role="status">
      {message}
      {pendingAcceptance && problem === undefined ? (
        <button type="button" disabled={retryDisabled} onClick={onRetryPending}>重试接受</button>
      ) : null}
      {pendingRejection ? (
        <button type="button" disabled={retryDisabled} onClick={onRetryRejection}>重试拒绝</button>
      ) : null}
      {pendingWithdraw ? (
        <button type="button" data-proposal-withdraw={proposalId} disabled={retryDisabled}
          onClick={onRetryWithdraw}>重试撤回</button>
      ) : null}
      {decisionMessage === "已复制候选文字。" && message !== "已复制候选文字。"
        ? <span>已复制候选文字。</span> : null}
    </p>
  );
}
