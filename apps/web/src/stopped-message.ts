import {
  StoryOSProtocolError, closeAgentRunKey, digestCreateAgentRun, getAgentRun,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  CreateAgentRunRequest, GetAgentRunResponse, ProjectScope,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { untilAnswered, type Tries } from "./command-tries.ts";
import { limitedFetch } from "./decision-request-limit.ts";
import { freezeRunControl, submitRunControl } from "./run-control-intent.ts";
import { canonicalValue } from "./canonical-value.ts";
import { NoAnswerError } from "./no-answer.ts";
import { isProjectDeleted } from "./project-deleted.ts";

/** A message that ended with no answer. The Server can have it, so its key closes before the next message goes. */
export type StoppedMessage = { idempotencyKey: string; request: CreateAgentRunRequest;
  /** The versions that a 重新生成 replaces. The editor hides their candidates until the key has its outcome. */
  versions?: readonly string[] };

type MessageStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export const stoppedMessageKey = (scope: ProjectScope) => `stopped_message:${scope.owner_user_id}:${scope.project_id}`;

export function readStoppedMessage(storage: MessageStorage, scope: ProjectScope): StoppedMessage | undefined {
  try {
    const { idempotencyKey, request, versions } = JSON.parse(storage.getItem(stoppedMessageKey(scope)) ?? "{}") as Partial<StoppedMessage>;
    return typeof idempotencyKey === "string" && request?.create_agent_run_input !== undefined
      ? { idempotencyKey, request, ...(versions === undefined ? {} : { versions }) } : undefined;
  } catch {
    return undefined;
  }
}

/** Keeps the message for a reload, or removes it. A refused write loses it only for a reload. */
export function keepStoppedMessage(storage: MessageStorage, scope: ProjectScope, message: StoppedMessage | undefined) {
  try {
    if (message === undefined) storage.removeItem(stoppedMessageKey(scope));
    else if (!isProjectDeleted(scope.project_id)) storage.setItem(stoppedMessageKey(scope), JSON.stringify(message));
  } catch {
    // The page has it.
  }
}

/**
 * Closes the key of `message`. When the Server admitted it first, its AgentRun is cancelled. Gives that Run, `"none"`
 * when there is no Run to show, or `undefined` when the key can still be open: the login ended, or `tries` did.
 */
export async function settleStoppedMessage({ idempotencyKey, request }: StoppedMessage, { tries, ...page }: {
  scope: ProjectScope; baseUrl: string; fetchImpl: typeof fetch; cryptoImpl: Crypto; tries: Tries })
  : Promise<GetAgentRunResponse | "none" | undefined> {
  const { scope, baseUrl, cryptoImpl } = page;
  const ask = <Answer>(send: (fetchImpl: typeof fetch) => Promise<Answer>) =>
    untilAnswered((limitMs) => send(limitedFetch(page.fetchImpl, limitMs, () => {})), tries);
  const loginEnded = (error: unknown) => error instanceof StoryOSProtocolError && error.status === 401;
  const digest = await digestCreateAgentRun(request, cryptoImpl);
  const closed = await ask(async (fetchImpl) => {
    const answer = await closeAgentRunKey({ baseUrl, fetchImpl, projectId: scope.project_id, idempotencyKey,
      request: { canonical_command_digest: digest } });
    if (canonicalValue(answer.project_scope) !== canonicalValue(scope)) throw new NoAnswerError("Another Project");
    return answer.outcome;
  });
  if (closed === undefined) return undefined;
  if ("error" in closed) return loginEnded(closed.error) ? undefined : "none";
  const { answer: outcome } = closed;
  if (outcome.outcome_kind === "closed") return "none";
  const cancel = freezeRunControl({ scope, cryptoImpl }, outcome, { kind: "cancel" });
  const cancelled = await ask((fetchImpl) => submitRunControl({ scope, baseUrl, fetchImpl }, cancel));
  if (cancelled === undefined || "error" in cancelled && loginEnded(cancelled.error)) return undefined;
  const run = await ask((fetchImpl) => getAgentRun({ baseUrl, fetchImpl, projectId: scope.project_id,
    runId: outcome.run_id }));
  return run === undefined ? undefined : "answer" in run ? run.answer : "none";
}
