import type { AcceptProposalRefusalReason, BlockProposalInspect }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { recoveryStatus, type SessionPosture } from "./proposal-recovery-surface.ts";

/** The Core refusal of the latest Acceptance of a Proposal Revision. `earlier` marks a refusal that the Local Edit Journal kept from an earlier page. */
export type AcceptanceRefusalStatus = { revisionId: string; reason: AcceptProposalRefusalReason; earlier: boolean };

/** The codes of an Acceptance problem that prove the request did nothing: the author can decide again (#2183). */
export const NO_EFFECT_PROBLEM_CODES: readonly string[] = ["challenge_invalid", "authentication_required",
  "request_site_refused"];

function refusalText(refusal: AcceptanceRefusalStatus): string {
  return refusal.reason === "missing_target" ? "目标段落已不在本章中，接受未生效。拒绝会关闭此候选。"
    : `${refusal.earlier ? "上次" : "此次"}接受已被拒绝，候选文字仍保留。`;
}

/**
 * The sentences of a click on Accept, Reject, Withdraw, or copy that the page refused, by their exact text (#2190).
 * `请先恢复写作会话。` and its longer form are not among them.
 */
export const REFUSED_CLICK_SENTENCES: readonly string[] = ["候选文字已变化。请检查当前版本。", "请先完成当前输入。",
  "请先保存候选文字。", "候选文字暂不能复制。请检查当前版本。"];

/** The status while a decision waits after a 429 of its Command Challenge (#2188). */
export const WAIT_MESSAGE = "操作有些频繁，稍等片刻会自动继续。";

export function ProposalDecisionStatus({
  proposalId, proposal, reload, waiting, problem, rejectionResult, sessionOpen, sessionBlocked,
  pendingRejection, pendingWithdraw, pendingAcceptance, decisionMessage, acceptanceRefusal, refusedClick,
  acceptanceChecked, retryDisabled, onRetryPending, onRetryRejection, onRetryWithdraw,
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
  decisionMessage: string | undefined;
  /** Only a refusal of the current Proposal Revision. */
  acceptanceRefusal: AcceptanceRefusalStatus | undefined;
  /** One of `REFUSED_CLICK_SENTENCES`. It shows after the status of the condition or of the refusal, or alone. */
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
  const message = reload ?? (waiting ? WAIT_MESSAGE : undefined) ?? (pendingRejection
    ? "拒绝结果尚未确认。请重试同一操作。"
    : rejectionResult === "conflicted" && !noEffect ? "正文已变化，拒绝结果请检查。"
      : (rejectionResult === "refused" || rejectionResult === "pre_admission_problem") && !noEffect
        ? "此次拒绝未生效，请检查当前候选文字。"
        : pendingWithdraw
          ? "撤回结果尚未确认。请重试同一操作。"
          : noEffect
            ? "上次接受请求已被拒绝，候选文字仍保留。"
            : pendingAcceptance
              ? proposal?.operation_resolution === "applied"
                ? "正文已变化；此次接受结果尚未确认。请重试同一操作。"
                : decisionMessage ?? "接受结果尚未确认。请重试同一操作。"
              : proposal !== undefined && proposal.operations.every(operation => operation.resolution !== "pending")
                ? !acceptanceChecked ? "正在同步正文。"
                  : decisionMessage?.includes("请刷新") ? decisionMessage : undefined
                : proposal === undefined ? decisionMessage
                  : [recoveryStatus(proposal, posture)
                    ?? (acceptanceRefusal === undefined ? undefined : refusalText(acceptanceRefusal)), refusedClick]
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
