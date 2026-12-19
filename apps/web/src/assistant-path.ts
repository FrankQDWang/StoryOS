import type { GetAgentRunResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { RequestReference, TranscriptExchange } from "./assistant-request-record.ts";
import type { ShownRun } from "./assistant-run-outcome.ts";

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
 * True when a branch can start after `run`: it completed with a final answer as the Server counts it (ADR 0111, ADR
 * 0140). The Run read gives that answer as an `answer` result with a text, also when the Run has proposed changes or
 * research results. A shown Run of an older record has no `results`, so its selected `advisory` decision with a text is
 * the answer.
 */
export function branchable(run: ShownRun): boolean {
  if (run.status !== "completed") return false;
  if (run.results === undefined) {
    return run.decision.kind === "advisory" && run.decision.selected && run.decision.text !== "";
  }
  return run.results.some((result) => result.kind === "answer" && result.text !== "");
}

/**
 * The record of the branch view at the shown turn of `runId` (ADR 0140), with the identity `correlationId` and no key
 * and no Snapshot: that turn is its current turn and the branch point, and the turns before it are its history. The
 * shown data of its Run come from the page (`shownRun`), and `run` is the Run read of the module when that turn is the
 * current turn of `reference`. Gives `undefined` when no shown turn has that Run, or when no branch can start after it.
 */
export function branchView(reference: RequestReference, run: GetAgentRunResponse | undefined, runId: string,
  correlationId: string): { reference: RequestReference; run: GetAgentRunResponse | undefined } | undefined {
  const { scope, opened } = reference;
  const view = (turn: Omit<RequestReference, "scope" | "correlationId" | "conversationChoice" | "branchedFrom"
    | "runId" | "history"> & { conversationId: string }, history: TranscriptExchange[], shownRun: ShownRun)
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
    if (run?.run_id !== runId || !branchable(run)) return undefined;
    return { reference: view({ ...reference, conversationId: run.conversation_id }, earlier, run), run };
  }
  const at = earlier.findIndex((turn) => turn.runId === runId);
  const turn = earlier[at];
  if (turn?.run === undefined || !branchable(turn.run)) return undefined;
  return { reference: view({ ...turn, chapterId: turn.chapterId ?? reference.chapterId }, earlier.slice(0, at),
    turn.run), run: undefined };
}
