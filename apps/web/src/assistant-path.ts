import type { RecordRun, RequestReference, TranscriptExchange } from "./assistant-request-record.ts";
import type { ShownRun } from "./assistant-run-outcome.ts";
import { memoryResult } from "./memory-writes.ts";

/**
 * The earlier turns of the path that `reference` shows. A branch shows the turns of its path in each Conversation. Each
 * other record shows only the turns of its own Conversation, because a browser session of an earlier version can hold
 * exchanges of an earlier Conversation. After `新对话` there is none.
 */
export function pathTurns(reference: Pick<RequestReference, "history" | "conversationId" | "conversationChoice"
  | "branchedFrom">): TranscriptExchange[] {
  if (reference.conversationChoice === "new") return [];
  const history = reference.history ?? [];
  return reference.branchedFrom !== undefined ? history
    : history.filter((exchange) => exchange.conversationId === reference.conversationId);
}

/**
 * True when a branch can start after `run`: it completed with an answer text, a suggestion, or a research result (ADR
 * 0140), and the first request of the branch sends its text or its summary. A shown Run of an older record has no
 * `results`, so its selected decision counts.
 */
export function branchable(run: ShownRun): boolean {
  if (run.status !== "completed") return false;
  // As for 复制, a text of only spaces is no answer, and a Memory result is none (ADR 0130).
  if (run.results === undefined) {
    const { decision } = run;
    return decision.kind === "prose_change" || decision.kind === "research_synthesis"
      || (decision.kind === "advisory" && decision.selected && decision.text.trim() !== "");
  }
  return run.results.some((result) => result.kind === "answer" ? result.text.trim() !== "" : !memoryResult(result));
}

/**
 * The record of the branch view at the shown turn of `runId` (ADR 0140), with the identity `correlationId` and no key
 * and no Snapshot: that turn is its current turn and the branch point, and the turns before it are its history. Its Run
 * is `shownRun`, the data of the page: `current`, the Run of the record, when that turn is its current turn, else the
 * shown Run of that turn. Gives `undefined` when no shown turn has that Run, or when no branch can start after it.
 */
export function branchView(reference: RequestReference, current: RecordRun | undefined, runId: string,
  correlationId: string): RequestReference | undefined {
  const { scope, opened } = reference;
  const view = (turn: Omit<RequestReference, "scope" | "correlationId" | "conversationChoice" | "branchedFrom"
    | "runId" | "history"> & { conversationId: string }, history: TranscriptExchange[], shownRun: RecordRun)
    : RequestReference => ({
    scope, correlationId, message: turn.message, chapterId: turn.chapterId, runId,
    conversationId: turn.conversationId, conversationChoice: "branch",
    branchedFrom: { conversationId: turn.conversationId, runId }, history, shownRun,
    ...(turn.referenceLabels === undefined ? {} : { referenceLabels: turn.referenceLabels }),
    ...(turn.skillNames === undefined ? {} : { skillNames: turn.skillNames }),
    ...(turn.guidance === undefined ? {} : { guidance: turn.guidance }),
    ...(turn.sentAt === undefined ? {} : { sentAt: turn.sentAt }),
    ...(opened === undefined ? {} : { opened }),
  });
  const earlier = pathTurns(reference);
  if (reference.conversationChoice !== "new" && reference.runId === runId) {
    if (current?.run_id !== runId || !branchable(current)) return undefined;
    return view({ ...reference, conversationId: current.conversation_id }, earlier, current);
  }
  const at = earlier.findIndex((turn) => turn.runId === runId);
  const turn = earlier[at];
  if (turn?.run === undefined || !branchable(turn.run)) return undefined;
  return view({ ...turn, chapterId: turn.chapterId ?? reference.chapterId }, earlier.slice(0, at),
    { ...turn.run, conversation_id: turn.conversationId });
}

/**
 * The record of the turn that shows again after a send with no admission, from the stored record of that send: the turn
 * that a 重新生成 replaces, else the last turn of the path. Gives `undefined` when nothing showed before the message.
 */
export function turnBefore({ scope, chapterId, conversationId, history = [], branchedFrom, opened, versionOf, replaced }:
  RequestReference): RequestReference | undefined {
  const isVersion = versionOf !== undefined;
  const shown = isVersion ? replaced : history.at(-1);
  if (shown?.run === undefined || shown.runId === undefined) return undefined;
  const { requestId, run, runId, result: _, status: __, ...turn } = shown;
  return { ...turn, scope, chapterId: turn.chapterId ?? chapterId, correlationId: requestId, runId,
    history: isVersion ? history : history.slice(0, -1), shownRun: { ...run, conversation_id: turn.conversationId },
    ...(opened === undefined ? {} : { opened }), ...(branchedFrom === undefined ? {} : { branchedFrom }),
    // The first message of a branch has no Conversation yet.
    ...(conversationId === undefined ? { conversationChoice: "branch" as const } : {}) };
}
