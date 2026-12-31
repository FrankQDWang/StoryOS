import { RELEASE_1_OPERATIONS, undoLatestAuthorAction }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { UndoLatestAuthorActionRequest, UndoLatestAuthorActionResponse }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { tryCommand } from "./command-tries.ts";
import { DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import { historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import { type CommandFlight, sendOwnedCommand } from "./owned-command.ts";
import { readAgainAfterFailure } from "./read-again.ts";
import { refusedByStoryOS } from "./refused-command.ts";

/**
 * True when the Undo of a command of the tree leaves the Current Chapter of the Project another one than `chapterId`, or
 * none. Only such an Undo has a commit and no Revision. Each other one stays in `chapterId`, also when
 * another tab set another Chapter current.
 */
export const leavesChapter = (answer: UndoLatestAuthorActionResponse, chapterId: string): boolean =>
  answer.effect.kind === "compensated" && answer.effect.authoritative_commit_id != null
    && answer.effect.authoritative_revision === undefined && "project" in answer
    && (answer.project.open.kind === "empty" || answer.project.open.current_chapter_id !== chapterId);

/**
 * True when the Server took a Rejection, or a letter in a rejected candidate, back and no card can come back (ADR 0157):
 * the answer has no commit and no Proposal Revision. The Undo of 全部替换 has its commits only in the receipt.
 */
export const givesNoCard = (answer: UndoLatestAuthorActionResponse): boolean =>
  answer.effect.kind === "compensated" && answer.receipt.authoritative_commit_ids.length === 0 && answer.proposal_revision_id == null;

/**
 * An Author Undo with no usable answer. `refused`: it changed nothing. `no_answer`: the page does not know its result, and
 * the next Undo of the same action has the same key. `moved`: the action is no longer the latest open one at the Server,
 * so the page has an earlier state. `frontier` is the latest open one.
 */
export type UndoFailure = { readonly failure: "refused" | "no_answer" }
  | { readonly failure: "moved"; readonly frontier: string | null | undefined };

/** An idempotency key stays until the page knows the result of its Undo. */
const flights = new Map<string, CommandFlight>();

/**
 * Takes the Author Action at `frontier` back. The Server takes no other one back, so a wrong number changes nothing. The
 * tries are the ones of each command (ADR 0164).
 */
export async function sendAuthorUndo<Result>({ projectId, frontier, base, baseUrl, fetchImpl, cryptoImpl, isGone, onSend, finish,
  readFrontier }: {
  projectId: string;
  frontier: string;
  /** The editor of the page. A Project with no Chapter has none (ADR 0155). */
  base?: { readonly editorSessionId: string; readonly revisionId: string } | undefined;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** True after the end of the view. No other request goes then. */
  isGone: () => boolean;
  onSend?: () => void;
  /** What the page needs with the answer. When it fails, the Undo has no result yet, and it goes again. */
  finish: (answer: UndoLatestAuthorActionResponse, fetchImpl: typeof fetch) => Promise<Result>;
  /** Reads the latest open action of the Server. */
  readFrontier: (fetchImpl: typeof fetch) => Promise<string | null | undefined>;
}): Promise<{ readonly result: Result } | UndoFailure> {
  const identity = [projectId, frontier, base?.editorSessionId, base?.revisionId].join("\n");
  // An earlier request of the same key can still apply, or it applied.
  let earlier = flights.has(identity);
  let read = undefined as { readonly frontier: string | null | undefined } | "failed" | undefined;
  const reads = async () => {
    const limited = limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {});
    read = isGone() ? "failed" : await readAgainAfterFailure(() => readFrontier(limited)).then((now) => ({ frontier: now }), () => "failed" as const);
    return read !== "failed";
  };
  let requests = 0;
  const end = await tryCommand(async (limitMs) => {
    if (isGone()) throw new Error("The view of the Author Undo ended");
    earlier ||= requests > 0;
    requests += 1;
    onSend?.();
    const limited = limitedFetch(fetchImpl, limitMs, () => {});
    return sendOwnedCommand<UndoLatestAuthorActionRequest, Result>({ baseUrl, projectId, cryptoImpl, fetchImpl: limited,
      flights, identity, endsCommand: () => true,
      request: (envelope) => ({ command_schema: RELEASE_1_OPERATIONS.undoLatestAuthorAction.requestSchema,
        undo_latest_author_action_input: { expected_author_undo_frontier_sequence: frontier,
          ...base === undefined ? {} : { expected_authoritative_revision_id: base.revisionId,
            editor_session_id: base.editorSessionId }, ...envelope } }),
      send: async (command) => finish(await undoLatestAuthorAction(command), limited) });
  }, reads);
  if ("answer" in end) return { result: end.answer };
  if (historicalAcknowledgementUnavailable(end.error)) {
    flights.delete(identity);
    throw end.error;
  }
  // An answer of another hop tells nothing about the Undo.
  const refused = refusedByStoryOS(end.error);
  if (refused && !earlier) {
    flights.delete(identity);
    return { failure: "refused" };
  }
  if (read === undefined) await reads();
  if (read === undefined || read === "failed") return { failure: "no_answer" };
  if (refused || read.frontier !== frontier) flights.delete(identity);
  if (read.frontier !== frontier) return { failure: "moved", frontier: read.frontier };
  return { failure: refused ? "refused" : "no_answer" };
}
