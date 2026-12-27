import {
  getEditorSession,
  RELEASE_1_OPERATIONS,
  StoryOSProtocolError,
  undoLatestAuthorAction,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import { isNoAnswer } from "./no-answer.ts";
import { nothingApplied, refusedByStoryOS } from "./refused-command.ts";
import type { RetryPauses } from "./retry-pauses.ts";
import type {
  GetEditorSessionResponse,
  UndoLatestAuthorActionRequest,
  UndoLatestAuthorActionResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import type { EditorReadyState, EditorWorkspace } from "./editor-types.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";
import { sessionWithState } from "./text-save.ts";

/** The Undo changed nothing at the Server. With `earlierBase`, the base of the page can be an earlier one. */
export type UndoUnchanged = { unchanged: true; earlierBase: boolean };
const UNCHANGED: UndoUnchanged = { unchanged: true, earlierBase: false };

/**
 * True when the Undo of a command of the tree leaves the Current Chapter of the Project another one than `chapterId`, or
 * none (ADR 0152). Only such an Undo has a commit and no Revision. Each other one stays in `chapterId`, also when
 * another tab set another Chapter current.
 */
export const leavesChapter = (answer: UndoLatestAuthorActionResponse, chapterId: string): boolean =>
  answer.effect.kind === "compensated" && answer.effect.authoritative_commit_id != null
    && answer.effect.authoritative_revision === undefined && "project" in answer
    && (answer.project.open.kind === "empty" || answer.project.open.current_chapter_id !== chapterId);

/**
 * True when the Server took a Rejection, or a letter in a rejected candidate, back and no card can come back (ADR 0157):
 * the answer has no commit and no Proposal Revision.
 */
export const givesNoCard = (answer: UndoLatestAuthorActionResponse): boolean =>
  answer.effect.kind === "compensated" && answer.effect.authoritative_commit_id == null && answer.proposal_revision_id == null;

export interface AuthorUndo {
  workspace: EditorReadyState;
  /** The Editor Session that the editor shows when the Undo starts. */
  session: GetEditorSessionResponse;
  /** The latest open action that the page knows. The Server takes no other one back, so a wrong number changes nothing. */
  frontier: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** False when input, or the end of the editor part, ended the wait for this Undo. */
  isCurrent: () => boolean;
  /** True after the close of the editor part. An Undo with no result then ends. */
  isGone?: () => boolean;
  pauses: RetryPauses;
  /** The command of the Undo goes out now. */
  onSend?: () => void;
  /** Gets the Editor Session after the answer. The texts take its base only after an effect in the Chapter. */
  onSession: (session: GetEditorSessionResponse) => void;
  /** The Server answered the Undo. */
  onAnswer?: (answer: UndoLatestAuthorActionResponse) => void;
}

export async function undoOwnedLatestAuthorAction(options: AuthorUndo):
  Promise<UndoLatestAuthorActionResponse | UndoUnchanged> {
  const base = options.session.base_snapshot;
  let settled: UndoLatestAuthorActionResponse;
  try {
    settled = await sendUndo(options, options.frontier, base.authoritative_head_revision_id);
  } catch (error) {
    if (historicalAcknowledgementUnavailable(error) || !refusedByStoryOS(error)) throw error;
    return UNCHANGED;
  }
  options.pauses.restart();
  options.onAnswer?.(settled);
  const { effect, editor_session_state: state } = settled;
  // The reopen at another Chapter installs its own base, so the page keeps the base of its Chapter until then.
  const stays = effect.kind === "reversal_required" || effect.kind === "compensated" && !leavesChapter(settled, base.chapter_id);
  const session = state == null ? undefined : sessionWithState(options.session, state);
  if (stays && options.isCurrent()) options.onSession(session ?? await readSession(options));
  // The text of the page stays, and the next press knows the latest open action. After the close of the editor part, the
  // texts can have the Session of another Chapter.
  else if (session !== undefined && options.isGone?.() !== true) options.onSession({ ...session, base_snapshot: base });
  return effect.kind === "conflicted" ? { unchanged: true, earlierBase: true } : settled;
}

/** The Editor Session after an Undo whose first answer is lost: the stored answer has no state (ADR 0106). */
async function readSession(options: AuthorUndo): Promise<GetEditorSessionResponse> {
  for (;;) {
    const read = await getEditorSession({
      baseUrl: options.baseUrl,
      projectId: options.workspace.partition.project_scope.project_id,
      editorSessionId: options.workspace.partition.editor_session_id,
      fetchImpl: options.fetchImpl,
    }).catch(async (error: unknown) => {
      if (!isNoAnswer(error) || !options.isCurrent()) throw error;
      await options.pauses.wait();
      return undefined;
    });
    if (!options.isCurrent()) throw new Error("Undo view changed");
    if (read !== undefined) return read;
  }
}

/** An earlier request of the Undo is lost, and the Server refuses each later one, so no answer tells what the Undo did. */
class UnknownUndoError extends Error {}

/**
 * Sends the Undo until an answer tells what it did, each time with the same idempotency key (ADR 0160). A refusal proves
 * that it changed nothing only while no earlier request is lost. `nothingApplied` proves it for each request of the key.
 */
async function sendUndo(options: AuthorUndo, frontier: string, expectedHead: string): Promise<UndoLatestAuthorActionResponse> {
  const idempotencyKey = uuidV7(options.cryptoImpl);
  const request = undoRequest(options.workspace, frontier, expectedHead, uuidV7(options.cryptoImpl));
  for (let lost = false; ;) {
    // Input or the end of the editor part ends an Undo that is not sent, and not one with a lost request.
    if (lost ? options.isGone?.() === true : !options.isCurrent()) throw new Error("Undo view changed");
    options.onSend?.();
    try {
      return await undoLatestAuthorAction({
        baseUrl: options.baseUrl,
        projectId: options.workspace.partition.project_scope.project_id,
        fetchImpl: options.fetchImpl,
        idempotencyKey,
        request,
      });
    } catch (error) {
      if (historicalAcknowledgementUnavailable(error) || nothingApplied(error)
        || !(error instanceof StoryOSProtocolError) && !isNoAnswer(error)) throw error;
      if (refusedByStoryOS(error)) {
        throw lost ? new UnknownUndoError("The result of the Author Undo is not known", { cause: error }) : error;
      }
      lost = true;
      await options.pauses.wait();
    }
  }
}

function undoRequest(workspace: EditorWorkspace, frontier: string, expectedHead: string, correlationId: string): UndoLatestAuthorActionRequest {
  return {
    command_schema: RELEASE_1_OPERATIONS.undoLatestAuthorAction.requestSchema,
    undo_latest_author_action_input: {
      expected_author_undo_frontier_sequence: frontier,
      expected_authoritative_revision_id: expectedHead,
      editor_session_id: workspace.partition.editor_session_id,
      client_contract_revision:
        RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: correlationId,
    },
  };
}
