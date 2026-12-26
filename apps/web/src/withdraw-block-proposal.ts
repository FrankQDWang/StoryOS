import { digestWithdrawProposal, RELEASE_1_OPERATIONS, withdrawProposal }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { DigestValue, ProjectScope, WithdrawProposalRequest, WithdrawProposalResponse }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE }
  from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import type { EditorReadyState, EditorWorkspace } from "./editor-types.ts";
import { decisionFetch, decisionLockName, type DecisionMarks } from "./proposal-decision-flow.ts";
import { DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS } from "./decision-request-limit.ts";
import { NO_HEADER } from "./owned-command.ts";
import { nothingApplied } from "./refused-command.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";

const SCHEMA = "storyos.local-edit-journal.withdraw-proposal.v1";

type WithdrawRecord = {
  key: string;
  schema_id: typeof SCHEMA;
  project_scope: ProjectScope;
  proposal_id: string;
  revision_id: string;
  journal_partition_id: string;
  idempotency_key: string;
  request: WithdrawProposalRequest;
  digest: DigestValue;
  /** A settled record with no `response` is of a Withdrawal that the Server refused, so it did not apply. */
  settlement: "unresolved" | "settled";
  response?: WithdrawProposalResponse;
};

type WithdrawTarget = {
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  workspace: EditorReadyState;
  proposalId: string;
  proposalRevisionId: string;
  targetRevisionId: string;
  marks?: DecisionMarks | undefined;
};

function withdrawKey(partitionId: string, proposalId: string, revisionId: string): string {
  return `withdraw:${partitionId}:${proposalId}:${revisionId}`;
}

function readRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Withdrawal record read failed"));
  });
}

function committed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Withdrawal record write failed"));
    transaction.onerror = () => reject(transaction.error ?? new Error("Withdrawal record write failed"));
  });
}

async function putRecord(database: IDBDatabase, record: WithdrawRecord): Promise<void> {
  const transaction = database.transaction("metadata", "readwrite", { durability: "strict" });
  transaction.objectStore("metadata").put(record);
  await committed(transaction);
}

async function readRecord(database: IDBDatabase, key: string): Promise<WithdrawRecord | undefined> {
  const row = await readRequest(database.transaction("metadata", "readonly")
    .objectStore("metadata").get(key));
  const record = row as WithdrawRecord | undefined;
  return record?.schema_id === SCHEMA ? record : undefined;
}

export async function pendingWithdrawIds(workspace: EditorWorkspace): Promise<string[]> {
  const prefix = `withdraw:${workspace.partition.journal_partition_id}:`;
  const rows = await readRequest(workspace.database.transaction("metadata", "readonly")
    .objectStore("metadata").getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`)));
  return (rows as WithdrawRecord[]).filter((row) => row.schema_id === SCHEMA
    && row.settlement === "unresolved").map((row) => row.proposal_id);
}

function responseMatches(record: WithdrawRecord, response: WithdrawProposalResponse): boolean {
  return response.schema_id === "storyos.command.withdraw-proposal.response.v1"
    && response.correlation_id === record.request.withdraw_proposal_input.correlation_id
    && response.project_scope.owner_user_id === record.project_scope.owner_user_id
    && response.project_scope.project_id === record.project_scope.project_id
    && response.receipt.proposal_id === record.proposal_id
    && response.receipt.idempotency_key === record.idempotency_key
    && response.receipt.result === response.effect.kind
    && response.receipt.proposal_revision_id === record.revision_id
    && JSON.stringify(response.receipt.command_digest) === JSON.stringify(record.digest);
}

async function sendWithdraw(options: Pick<WithdrawTarget, "baseUrl" | "fetchImpl"
  | "workspace" | "marks">, record: WithdrawRecord, limitMs = DECISION_SEND_LIMIT_MS): Promise<WithdrawProposalResponse> {
  options.marks?.released?.();
  const limited = decisionFetch(options.fetchImpl, limitMs, options.marks);
  if (record.settlement === "settled" && record.response !== undefined
    && responseMatches(record, record.response)) return record.response;
  try {
    const response = await withdrawProposal({
      baseUrl: options.baseUrl,
      projectId: record.project_scope.project_id,
      proposalId: record.proposal_id,
      fetchImpl: limited,
      idempotencyKey: record.idempotency_key,
      ...NO_HEADER,
      request: record.request,
    });
    if (!responseMatches(record, response)) {
      throw new Error("Withdrawal acknowledgement does not match the frozen command");
    }
    await putRecord(options.workspace.database, { ...record, settlement: "settled", response });
    return response;
  } catch (error) {
    await putRecord(options.workspace.database, { ...record,
      settlement: nothingApplied(error) ? "settled" : "unresolved" });
    throw error;
  }
}

export async function withdrawDisplayedBlockProposal(options: WithdrawTarget): Promise<WithdrawProposalResponse> {
  if (globalThis.navigator?.locks === undefined) {
    throw new Error("Protected Withdrawal transport lock is unavailable");
  }
  const workspace = options.workspace;
  return navigator.locks.request(
    decisionLockName(workspace, options.proposalId),
    async () => {
      const key = withdrawKey(workspace.partition.journal_partition_id, options.proposalId,
        options.proposalRevisionId);
      const existing = await readRecord(workspace.database, key);
      // A Withdrawal that did not apply has its answer, so the next click is a new Withdrawal (#2562).
      if (existing !== undefined && (existing.settlement === "unresolved"
        || existing.response?.effect.kind === "resolved")) return sendWithdraw(options, existing);
      const request: WithdrawProposalRequest = {
        command_schema: RELEASE_1_OPERATIONS.withdrawProposal.requestSchema,
        withdraw_proposal_input: {
          cause: "author",
          proposal_revision_id: options.proposalRevisionId,
          expected_closure: "open",
          expected_target_revisions: [options.targetRevisionId],
          withdrawal_reason: { kind: "author_withdrew", note: { kind: "omitted" } },
          editor_session_id: workspace.partition.editor_session_id,
          client_contract_revision:
            RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
          security_policy_revision: SECURITY_POLICY_REVISION,
          correlation_id: uuidV7(options.cryptoImpl),
        },
      };
      const digest = await digestWithdrawProposal(request, options.cryptoImpl);
      const record: WithdrawRecord = {
        key,
        schema_id: SCHEMA,
        project_scope: workspace.partition.project_scope,
        proposal_id: options.proposalId,
        revision_id: options.proposalRevisionId,
        journal_partition_id: workspace.partition.journal_partition_id,
        idempotency_key: uuidV7(options.cryptoImpl),
        request,
        digest,
        settlement: "unresolved",
      };
      await putRecord(workspace.database, record);
      return sendWithdraw(options, record);
    });
}

export async function retryPendingDisplayedWithdraw(options: Pick<WithdrawTarget, "baseUrl"
  | "fetchImpl" | "workspace" | "proposalId" | "marks">): Promise<WithdrawProposalResponse> {
  if (globalThis.navigator?.locks === undefined) {
    throw new Error("Protected Withdrawal transport lock is unavailable");
  }
  const workspace = options.workspace;
  return navigator.locks.request(
    decisionLockName(workspace, options.proposalId),
    async () => {
      const prefix = `withdraw:${workspace.partition.journal_partition_id}:${options.proposalId}:`;
      const rows = await readRequest(workspace.database.transaction("metadata", "readonly")
        .objectStore("metadata").getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`)));
      const pending = (rows as WithdrawRecord[]).filter((row) => row.schema_id === SCHEMA
        && row.settlement === "unresolved");
      const record = pending.length === 1 ? pending[0] : undefined;
      if (record === undefined) throw new Error("Withdrawal recovery is not available");
      if (record.journal_partition_id !== workspace.partition.journal_partition_id) {
        throw new Error("请先恢复写作会话。");
      }
      return sendWithdraw(options, record, DECISION_RETRY_LIMIT_MS);
    });
}

type DisplayedWithdrawControl = {
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  workspace: EditorReadyState | undefined;
  markBusy: (proposalId: string) => void;
  markIdle: () => void;
  /** The end of a call that the end of the display cancelled. */
  endAfterCancel?: (() => void) | undefined;
  report: (proposalId: string, message: string) => void;
  refresh: () => void;
  /** A resolved Withdrawal closed this Proposal. Its Operations do not show from the reads before it (#1979). */
  withdrawn: (proposalId: string, action: string | null) => void;
  onAccepted: () => Promise<void>;
  marks?: DecisionMarks | undefined;
};

export const WITHDRAWN_MESSAGE = "已撤回，正文保持不变。";
const UNCHANGED = { conflicted: "正文已变化，撤回未完成。", no_effect: "此次撤回没有改变候选文字。",
  refused: "撤回未生效，请检查当前候选文字。" } as const;
/** The sentences of a settled Withdrawal that did not change the Proposal. */
export const WITHDRAW_UNCHANGED_MESSAGES: readonly string[] = Object.values(UNCHANGED);

function withdrawEffectMessage(kind: WithdrawProposalResponse["effect"]["kind"]): string {
  return kind === "resolved" ? WITHDRAWN_MESSAGE : UNCHANGED[kind];
}

/** Shows the failure of a Withdrawal. After a refusal that proves that nothing applied, the page opens again. */
async function withdrawFailed(input: DisplayedWithdrawControl, proposalId: string, error: unknown): Promise<void> {
  const refused = nothingApplied(error);
  input.report(proposalId, refused ? UNCHANGED.refused : error instanceof Error && error.message.startsWith("请先")
    ? error.message : "撤回结果尚未确认。请重试同一操作。");
  input.refresh();
  if (refused) await input.onAccepted().catch(() => {});
}

export function dispatchDisplayedWithdraw(input: DisplayedWithdrawControl & {
  target: { proposalId: string; revisionId: string };
  pending: boolean;
  busy: boolean;
  displayedRevisionId: string | undefined;
  eligible: boolean;
  sessionReady: boolean;
  /** Takes the candidates of the Proposal away after the checks (ADR 0123). */
  takeAway: (proposalId: string) => void;
  /** The Proposal for the command after the save of the input, or the sentence of a click that sends no command. */
  decisionProposal: () => Promise<{ proposal: { revision_id: string }; headRevisionId: string } | string>;
}): void {
  if (input.busy) return;
  if (input.pending) {
    dispatchDisplayedWithdrawRetry({ ...input, proposalId: input.target.proposalId });
    return;
  }
  const workspace = input.workspace;
  if (input.displayedRevisionId === undefined || workspace === undefined || !input.eligible
    || !input.sessionReady || input.displayedRevisionId !== input.target.revisionId) {
    input.report(input.target.proposalId, "候选文字已变化。请检查当前版本。");
    input.refresh();
    return;
  }
  input.markBusy(input.target.proposalId);
  input.takeAway(input.target.proposalId);
  void (async () => {
    try {
      const decided = await input.decisionProposal();
      if (typeof decided === "string") {
        input.report(input.target.proposalId, decided);
        return;
      }
      const response = await withdrawDisplayedBlockProposal({
        baseUrl: input.baseUrl, fetchImpl: input.fetchImpl, cryptoImpl: input.cryptoImpl,
        workspace, proposalId: input.target.proposalId,
        proposalRevisionId: decided.proposal.revision_id,
        targetRevisionId: decided.headRevisionId, marks: input.marks,
      });
      if (response.receipt.proposal_id !== input.target.proposalId) {
        throw new Error("撤回结果的身份不匹配。");
      }
      input.report(input.target.proposalId, withdrawEffectMessage(response.effect.kind));
      if (response.effect.kind === "resolved") {
        input.withdrawn(response.receipt.proposal_id, response.effect.author_action_sequence);
      }
      input.refresh();
      await input.onAccepted();
    } catch (error) {
      // The display is gone, and nothing of the page changes (#2188 rule 4).
      if (input.marks?.cancelled === true) return;
      await withdrawFailed(input, input.target.proposalId, error);
    } finally {
      if (input.marks?.cancelled !== true) input.markIdle();
      else input.endAfterCancel?.();
    }
  })();
}

export function dispatchDisplayedWithdrawRetry(input: DisplayedWithdrawControl & {
  proposalId: string;
  busy: boolean;
}): void {
  const workspace = input.workspace;
  if (input.busy || workspace === undefined) return;
  input.markBusy(input.proposalId);
  void (async () => {
    try {
      const response = await retryPendingDisplayedWithdraw({
        baseUrl: input.baseUrl, fetchImpl: input.fetchImpl, workspace, proposalId: input.proposalId, marks: input.marks,
      });
      input.report(input.proposalId, withdrawEffectMessage(response.effect.kind));
      if (response.effect.kind === "resolved") {
        input.withdrawn(response.receipt.proposal_id, response.effect.author_action_sequence);
      }
      input.refresh();
      await input.onAccepted();
    } catch (error) {
      await withdrawFailed(input, input.proposalId, error);
    } finally {
      input.markIdle();
    }
  })();
}
