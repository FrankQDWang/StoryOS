import { cancelAgentRun, pauseAgentRun, RELEASE_1_OPERATIONS, steerAgentRun } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { CancelAgentRunRequest, GetAgentRunResponse, PauseAgentRunRequest, ProjectScope, SelectionReference,
  SteerAgentRunRequest } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import type { AssistantContext } from "./writing-assistant-panel.tsx";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";
import { NoAnswerError } from "./no-answer.ts";
import { isProjectDeleted } from "./project-deleted.ts";

type Target = { scope: ProjectScope; runId: string; conversationId: string; idempotencyKey: string };
export type RunControlIntent = Target & (
  { kind: "pause"; request: PauseAgentRunRequest }
  | { kind: "cancel"; request: CancelAgentRunRequest }
  | { kind: "guidance"; request: SteerAgentRunRequest; labels?: string[]; referenceKeys?: string[];
    /** The Server found the Run settled, so the message waits to go as the next AgentRun. */
    resend?: true;
    /** The message came from the card of selected text, so the draft of the composer is another text. */
    card?: true;
    /** For a message of the card: the keys of all its references in the draft, also the ones of the composer. */
    readKeys?: string[] }
);

/** The sentences after a run control: a refusal, a Run that ended before it, and a failed read of the Run after it. */
export const CONTROL_REFUSED_SENTENCE = "这次操作未被接收。请检查当前任务和写作权限。";
export const CONTROL_LATE_SENTENCE = "任务已结束，这次操作未执行。";
export const CONTROL_UNREAD_SENTENCE = "操作已确认，任务状态暂不可读取。请稍后检查。";

export function runControlKey(scope: ProjectScope) {
  return `run_control:${scope.owner_user_id}:${scope.project_id}`;
}

export function readRunControl(scope: ProjectScope, storage: Pick<Storage, "getItem"> | undefined = globalThis.sessionStorage)
  : RunControlIntent | undefined {
  try {
    return runControlOf(JSON.parse(storage?.getItem(runControlKey(scope)) ?? "null"), scope);
  } catch {
    return undefined;
  }
}

/** The valid run control of a stored `value` of this Project. */
export function runControlOf(value: unknown, scope: ProjectScope): RunControlIntent | undefined {
  try {
    const intent = value as RunControlIntent;
    if (intent.scope?.owner_user_id !== scope.owner_user_id || intent.scope.project_id !== scope.project_id
      || typeof intent.runId !== "string" || typeof intent.conversationId !== "string"
      || typeof intent.idempotencyKey !== "string") return undefined;
    switch (intent.kind) {
      case "pause":
        return intent.request.command_schema === RELEASE_1_OPERATIONS.pauseAgentRun.requestSchema
          && typeof intent.request.pause_agent_run_input.correlation_id === "string" ? intent : undefined;
      case "cancel":
        return intent.request.command_schema === RELEASE_1_OPERATIONS.cancelAgentRun.requestSchema
          && typeof intent.request.cancel_agent_run_input.correlation_id === "string" ? intent : undefined;
      case "guidance":
        return intent.request.command_schema === RELEASE_1_OPERATIONS.steerAgentRun.requestSchema
          && intent.request.steer_agent_run_input.conversation_id === intent.conversationId
          && typeof intent.request.steer_agent_run_input.author_message.text === "string"
          && (intent.resend === undefined || intent.resend === true)
          && (intent.card === undefined || intent.card === true)
          && (intent.readKeys === undefined || (Array.isArray(intent.readKeys)
            && intent.readKeys.every((key) => typeof key === "string"))) ? intent : undefined;
    }
  } catch {
    return undefined;
  }
}

export function saveRunControl(intent: RunControlIntent) {
  if (isProjectDeleted(intent.scope.project_id)) return;
  globalThis.sessionStorage?.setItem(runControlKey(intent.scope), JSON.stringify(intent));
}

export function clearRunControl(intent: RunControlIntent) {
  if (readRunControl(intent.scope)?.idempotencyKey === intent.idempotencyKey) {
    globalThis.sessionStorage?.removeItem(runControlKey(intent.scope));
  }
}

/** Removes the stored guidance that waits for a resend, after the panel records it or the author changes it. */
export function clearResendRunControl(scope: ProjectScope) {
  const intent = readRunControl(scope);
  if (intent?.kind === "guidance" && intent.resend === true) globalThis.sessionStorage?.removeItem(runControlKey(scope));
}

export function freezeRunControl(context: Pick<AssistantContext, "scope" | "cryptoImpl">, run: Pick<GetAgentRunResponse, "run_id" | "conversation_id">,
  action: { kind: "cancel" }
    | { kind: "guidance"; text: string; references: SelectionReference[]; labels: string[]; keys: string[];
      card?: boolean; read?: string[] },
): RunControlIntent {
  const target = { scope: context.scope, runId: run.run_id, conversationId: run.conversation_id,
    idempotencyKey: uuidV7(context.cryptoImpl) };
  const binding = {
    client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
    security_policy_revision: SECURITY_POLICY_REVISION,
    correlation_id: uuidV7(context.cryptoImpl),
  };
  switch (action.kind) {
    case "cancel":
      return { ...target, kind: "cancel", request: { command_schema: RELEASE_1_OPERATIONS.cancelAgentRun.requestSchema,
        cancel_agent_run_input: binding } };
    case "guidance":
      return { ...target, kind: "guidance", labels: action.labels, referenceKeys: action.keys,
        ...action.card === true ? { card: true as const, readKeys: action.read ?? action.keys } : {},
        request: { command_schema: RELEASE_1_OPERATIONS.steerAgentRun.requestSchema,
          steer_agent_run_input: { ...binding, conversation_id: run.conversation_id,
            author_message: { text: action.text },
            ...action.references.length === 0 ? {} : { selection_references: action.references } } } };
  }
}

export async function submitRunControl(context: Pick<AssistantContext, "scope" | "baseUrl" | "fetchImpl">,
  intent: RunControlIntent) {
  if (context.scope.owner_user_id !== intent.scope.owner_user_id
    || context.scope.project_id !== intent.scope.project_id) throw new Error("Run control Scope changed");
  const commandKind = ({ pause: "pauseAgentRun", cancel: "cancelAgentRun", guidance: "steerAgentRun" } as const)[intent.kind];
  const command = { baseUrl: context.baseUrl, fetchImpl: context.fetchImpl, projectId: intent.scope.project_id,
    runId: intent.runId, idempotencyKey: intent.idempotencyKey };
  const response = intent.kind === "pause" ? await pauseAgentRun({ ...command, request: intent.request })
    : intent.kind === "cancel" ? await cancelAgentRun({ ...command, request: intent.request })
    : await steerAgentRun({ ...command, request: intent.request });
  if (response.project_scope.owner_user_id !== intent.scope.owner_user_id
    || response.project_scope.project_id !== intent.scope.project_id
    || response.receipt.command_kind !== commandKind
    || ("run_id" in response.effect && response.effect.run_id !== intent.runId)) {
    throw new NoAnswerError("Run control response Scope mismatch");
  }
  return response;
}
