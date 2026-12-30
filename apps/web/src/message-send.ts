import {
  closeAgentRunKey, createAgentRun, digestCreateAgentRun,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { CreateAgentRunRequest, GetAgentRunResponse, ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { RequestReference } from "./assistant-request-record.ts";
import { canonicalValue } from "./canonical-value.ts";
import { untilAnswered, type Tries } from "./command-tries.ts";
import { NoAnswerError } from "./no-answer.ts";
import type { PageTimers } from "./page-timers.ts";
import { isProjectDeleted } from "./project-deleted.ts";
import { editsProject } from "./project-edit-lock.ts";
import { commandRefusalCode } from "./refused-command.ts";
import type { NetworkEvents } from "./retry-pauses.ts";
import { freezeRunControl, submitRunControl } from "./run-control-intent.ts";

/** The record of a message whose frozen request can go again. */
export type SentMessage = RequestReference & { idempotencyKey: string; request: CreateAgentRunRequest };
export type RunIds = { run_id: string; conversation_id: string };
/** The Run of a stopped message after its cancellation. */
export type StoppedRun = RunIds & { status: GetAgentRunResponse["status"] };

/**
 * Why a send ended with no admission: the author stopped it, or left its Conversation, the Server refused it, or no
 * request could start.
 */
export type SendEnd = { cause: "stopped" | "left" | "not_started" } | { cause: "refused"; error: unknown };

/** A message that ended with no answer. The Server can have it, so its key closes before the next message goes. */
export type StoppedMessage = { sent: SentMessage; left: boolean };

type MessageStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export const stoppedMessageKey = (scope: ProjectScope) => `stopped_message:${scope.owner_user_id}:${scope.project_id}`;

/** The sends of one Project, each until its one end: the answer of the Server, or an act of the author. */
export interface MessageSends<Origin> {
  /** Closes the key of the message that an earlier page view stopped. */
  start(): void;
  /** Starts a send at the click. `undefined` for the send of an earlier page view. */
  begin(origin: Origin | undefined): Sending<Origin>;
  /** True while `sending` has no end. */
  goes(sending: Sending<Origin>): boolean;
  /** Waits for the outcome of the key of the last stopped message. False: it is not known. */
  settled(): Promise<boolean>;
  /** Sends `current` until the Server answers. `first`: no copy of it went before. */
  go(sending: Sending<Origin>, current: SentMessage, first: boolean): Promise<void>;
  /** Ends the send. Gives false when there is none. */
  end(end: SendEnd): boolean;
}

export type Sending<Origin> = {
  readonly origin: Origin | undefined;
  /** The record, from the first request on. */
  current?: SentMessage;
  /** The end of the tries, and the end of the request on its way. */
  readonly loop: AbortController;
  readonly request: AbortController;
};

export function createMessageSends<Origin>({ scope, baseUrl, fetchImpl, cryptoImpl, timers, storage, network, kept, ending,
  onAdmitted, onEnd, onStopped, onOutcome, reportError }: {
  scope: ProjectScope; baseUrl: string; fetchImpl: typeof fetch; cryptoImpl: Crypto; timers: PageTimers;
  storage: MessageStorage; network: NetworkEvents;
  /** The message that an earlier page view stopped. */
  kept: StoppedMessage | undefined;
  /** The end of the page view. A request on its way stays: the next page view sends it again. */
  ending: AbortSignal;
  onAdmitted: (sending: Sending<Origin>, sent: SentMessage, run: RunIds) => Promise<void>;
  onEnd: (sending: Sending<Origin>, end: SendEnd) => Promise<void>;
  /** The author stopped a message that the Server can have. It runs before `onEnd`. */
  onStopped: (message: StoppedMessage) => void;
  /** The key of a stopped message is closed, or the Server has its cancelled Run. */
  onOutcome: (message: StoppedMessage, run: StoppedRun | undefined) => void;
  reportError: (error: unknown) => void;
}): MessageSends<Origin> {
  const page = { scope, baseUrl, fetchImpl, cryptoImpl };
  let open: Sending<Origin> | undefined;
  let stopped = kept;
  let settling: Promise<void> | undefined;

  /** Keeps the message for a reload, or removes it. A refused write loses it only for a reload. */
  const keep = (message: StoppedMessage | undefined) => {
    stopped = message;
    try {
      if (message === undefined) storage.removeItem(stoppedMessageKey(scope));
      else if (!isProjectDeleted(scope.project_id)) storage.setItem(stoppedMessageKey(scope), JSON.stringify(message));
    } catch {
      // The page has it.
    }
  };
  const settle = ({ sent }: StoppedMessage) => {
    const mine = closeMessage(sent, page, { fetchImpl, signal: ending, timers, network }).then((outcome) => {
      if (ending.aborted || outcome === undefined || stopped === undefined) return;
      const message = stopped;
      keep(undefined);
      onOutcome(message, outcome.run);
    }).catch(reportError).then(() => { if (settling === mine) settling = undefined; });
    settling = mine;
  };
  const end = (why: SendEnd, atServer: boolean) => {
    const sending = open;
    if (sending === undefined) return false;
    open = undefined;
    sending.loop.abort();
    sending.request.abort();
    // A read-only tab only leaves the view. The tab that edits has the message (ADR 0166).
    if (atServer && sending.current !== undefined && editsProject(scope.project_id)) {
      const message = { sent: sending.current, left: why.cause === "left" };
      keep(message);
      onStopped(message);
      settle(message);
    }
    void onEnd(sending, why).catch(reportError);
    return true;
  };
  ending.addEventListener("abort", () => { open?.loop.abort(); }, { once: true });
  return {
    start() {
      if (stopped !== undefined && editsProject(scope.project_id)) settle(stopped);
    },
    begin: (origin) => open = { origin, loop: new AbortController(), request: new AbortController() },
    goes: (sending) => open === sending,
    async settled() {
      if (settling === undefined && stopped !== undefined) settle(stopped);
      await settling;
      return stopped === undefined;
    },
    async go(sending, current, first) {
      sending.current = current;
      const answered = await untilAnswered(async (limited) => {
        const admitted = await createAgentRun({ baseUrl, projectId: scope.project_id, request: current.request,
          idempotencyKey: current.idempotencyKey, fetchImpl: limited });
        if (canonicalValue(admitted.project_scope) !== canonicalValue(scope)
          || (current.conversationId !== undefined && admitted.conversation_id !== current.conversationId)) {
          throw new NoAnswerError("Run admission Scope mismatch");
        }
        return admitted;
      }, { fetchImpl, signal: sending.loop.signal, request: sending.request.signal, timers, network, first });
      // After the end of the page view, the record in the storage sends the request again in the next one.
      if (answered === undefined) return;
      if ("error" in answered) {
        const { error } = answered;
        // The refusal is of this copy only, so an earlier copy can have a Run.
        end({ cause: "refused", error }, !answered.first || commandRefusalCode(error) === undefined);
        return;
      }
      open = undefined;
      const { effect, conversation_id: conversationId } = answered.answer;
      await onAdmitted(sending, current, { run_id: effect.run_id, conversation_id: conversationId });
    },
    end(why) {
      if (why.cause === "left" && stopped !== undefined && editsProject(scope.project_id)) keep({ ...stopped, left: true });
      return end(why, why.cause !== "not_started");
    },
  };
}

/** The stopped message in the storage. `read` gives the valid record of a stored one. */
export function readStoppedMessage(storage: MessageStorage, scope: ProjectScope,
  read: (raw: string) => RequestReference | undefined): StoppedMessage | undefined {
  try {
    const { sent: raw, left } = JSON.parse(storage.getItem(stoppedMessageKey(scope)) ?? "{}") as Partial<StoppedMessage>;
    const sent = raw === undefined ? undefined : read(JSON.stringify(raw));
    return sent?.idempotencyKey === undefined || sent.request === undefined ? undefined
      : { sent: { ...sent, idempotencyKey: sent.idempotencyKey, request: sent.request }, left: left === true };
  } catch {
    return undefined;
  }
}

/**
 * Closes the key of `sent`. When the Server admitted the message first, its AgentRun is cancelled, and `run` names it.
 * Gives `undefined` when the outcome is not known: a refusal proves nothing about the key.
 */
async function closeMessage({ idempotencyKey, request }: SentMessage,
  page: { scope: ProjectScope; baseUrl: string; cryptoImpl: Crypto }, tries: Tries)
  : Promise<{ run?: StoppedRun } | undefined> {
  const { scope, baseUrl, cryptoImpl } = page;
  const digest = await digestCreateAgentRun(request, cryptoImpl);
  const closed = await untilAnswered(async (fetchImpl) => {
    const answer = await closeAgentRunKey({ baseUrl, fetchImpl, projectId: scope.project_id, idempotencyKey,
      request: { canonical_command_digest: digest } });
    if (canonicalValue(answer.project_scope) !== canonicalValue(scope)) throw new NoAnswerError("Another Project");
    return answer.outcome;
  }, tries);
  if (closed === undefined || "error" in closed) return undefined;
  if (closed.answer.outcome_kind === "closed") return {};
  const { run_id, conversation_id } = closed.answer;
  const cancel = freezeRunControl(page, { run_id, conversation_id }, { kind: "cancel" });
  const cancelled = await untilAnswered((fetchImpl) => submitRunControl({ scope, baseUrl, fetchImpl }, cancel), tries);
  if (cancelled === undefined || "error" in cancelled) return undefined;
  // A conflict tells that the Run ended before the cancellation.
  const { effect } = cancelled.answer;
  return { run: { run_id, conversation_id, status: effect.kind === "conflicted" ? "completed" : "cancelled" } };
}
