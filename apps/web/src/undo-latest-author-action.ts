import {
  getEditorSession,
  RELEASE_1_OPERATIONS,
  StoryOSProtocolError,
  undoLatestAuthorAction,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import { isNoAnswer } from "./no-answer.ts";
import { challengeRefused, commandRefusalCode, refusedByStoryOS } from "./refused-command.ts";
import type { RetryPauses } from "./retry-pauses.ts";
import type {
  EditorBaseSnapshot,
  GetEditorSessionResponse,
  UndoLatestAuthorActionRequest,
  UndoLatestAuthorActionResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import type { EditorReadyState, EditorWorkspace, PendingEditProjection } from "./editor-types.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";

const U64 = /^(?:0|[1-9][0-9]{0,19})$/;
const positiveU64 = (value: unknown): value is string =>
  typeof value === "string" && U64.test(value) && BigInt(value) > 0n
    && BigInt(value) <= 18446744073709551615n;

/** The Undo changed nothing at the Server. With `earlierBase`, the base of the page can be an earlier one. */
export type UndoUnchanged = { unchanged: true; earlierBase: boolean };
const UNCHANGED: UndoUnchanged = { unchanged: true, earlierBase: false };

export async function installAuthoritativeBaseSnapshot(
  workspace: EditorWorkspace,
  base: EditorBaseSnapshot,
): Promise<void> {
  const partitionId = workspace.partition.journal_partition_id;
  const transaction = workspace.database.transaction(["metadata"], "readwrite", {
    durability: "strict",
  });
  transaction.objectStore("metadata").put({
    key: `active_base:${partitionId}`,
    value: base,
  });
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(
      transaction.error ?? new Error("IndexedDB transaction aborted"),
    );
    transaction.onerror = () => reject(
      transaction.error ?? new Error("IndexedDB transaction failed"),
    );
  });
}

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

/** The Chapter of the latest open action when it is another one than the Chapter of the page (ADR 0152). */
export function laterChapter(session: GetEditorSessionResponse): string | undefined {
  const chapterId = session.author_undo_frontier_chapter_id;
  return chapterId == null || chapterId === session.base_snapshot.chapter_id ? undefined : chapterId;
}

export interface AuthorUndo {
  workspace: EditorReadyState;
  /** The projection that the editor shows when the Undo starts. */
  projection: PendingEditProjection;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /** False when input, or the end of the editor part, ended the wait for this Undo. */
  isCurrent: () => boolean;
  /** True after the close of the editor part. An Undo with no result then ends. */
  isGone?: () => boolean;
  pauses: RetryPauses;
  /** The Server refused the only request of the Undo with a rate limit, so the Undo waits and is not sent now. */
  onRateLimit?: () => void;
  /** The only Author Undo Frontier that this Undo can take back. */
  after?: string | null | undefined;
  /** The Author Undo Frontier that the read gave, also when input abandoned the Undo. */
  onFrontier?: (frontier: string | null | undefined) => void;
  /** True for a latest action that no Author Undo takes back here: for example an undo or a redo of the page (ADR 0150). */
  keeps?: (frontier: string) => boolean;
  /** The command of the Undo goes out now. */
  onSend?: () => void;
  /** The Server answered the Undo. The read of the Editor Session after the answer did not start. */
  onAnswer?: (answer: UndoLatestAuthorActionResponse) => void;
}

export async function undoOwnedLatestAuthorAction(options: AuthorUndo):
  Promise<UndoLatestAuthorActionResponse | UndoUnchanged | undefined> {
  // An editor that needs attention keeps its state.
  if (options.projection.save_state === "needs_attention") return undefined;
  if (options.projection.save_state !== "saved") return UNCHANGED;
  const base = options.workspace.session.base_snapshot;
  const canonical = await getEditorSession({
    baseUrl: options.baseUrl,
    projectId: options.workspace.partition.project_scope.project_id,
    editorSessionId: options.workspace.partition.editor_session_id,
    fetchImpl: options.fetchImpl,
  }).catch(() => undefined);
  if (canonical === undefined) return UNCHANGED;
  if (canonical.project_scope.owner_user_id
      !== options.workspace.partition.project_scope.owner_user_id
    || canonical.project_scope.project_id
      !== options.workspace.partition.project_scope.project_id
    || canonical.editor_session.editor_session_id
      !== options.workspace.partition.editor_session_id) {
    throw new Error("Author Undo requires the current Editor Session");
  }
  options.onFrontier?.(canonical.author_undo_frontier_sequence);
  if (canonical.base_snapshot.chapter_id !== base.chapter_id
    || canonical.base_snapshot.authoritative_head_revision_id !== base.authoritative_head_revision_id
    || options.after !== undefined && options.after !== (canonical.author_undo_frontier_sequence ?? null)) {
    return { unchanged: true, earlierBase: true };
  }
  if (!options.isCurrent()) throw new Error("Undo view changed");
  // The base of the Local Edit Journal stays, because each append compares the two.
  options.workspace.session = { ...canonical, base_snapshot: base };
  const frontier = canonical.author_undo_frontier_sequence;
  const expectedHead = canonical.base_snapshot.authoritative_head_revision_id;
  if (!positiveU64(frontier) || options.keeps?.(frontier) === true) return undefined;
  let settled: UndoLatestAuthorActionResponse;
  try {
    settled = await sendUndo(options, frontier, expectedHead);
  } catch (error) {
    if (historicalAcknowledgementUnavailable(error) || !refusedByStoryOS(error)) throw error;
    return UNCHANGED;
  }
  options.pauses.restart();
  options.onAnswer?.(settled);
  if (settled.effect.kind === "conflicted") return { unchanged: true, earlierBase: true };
  // The reopen at another Chapter installs its own base, so the page keeps the base of its Chapter until then.
  if (options.isCurrent() && (settled.effect.kind === "reversal_required"
    || settled.effect.kind === "compensated" && !leavesChapter(settled, base.chapter_id))) {
    await refreshSessionAfterCompensation(options);
  }
  return settled;
}

async function refreshSessionAfterCompensation(options: AuthorUndo): Promise<void> {
  const read = () => getEditorSession({
    baseUrl: options.baseUrl,
    projectId: options.workspace.partition.project_scope.project_id,
    editorSessionId: options.workspace.partition.editor_session_id,
    fetchImpl: options.fetchImpl,
  });
  let canonical: GetEditorSessionResponse | undefined;
  while (canonical === undefined) {
    try {
      canonical = await read();
    } catch (error) {
      if (!isNoAnswer(error) || !options.isCurrent()) throw error;
      await options.pauses.wait();
    }
    if (!options.isCurrent()) throw new Error("Undo view changed");
  }
  await installAuthoritativeBaseSnapshot(options.workspace, canonical.base_snapshot);
  if (!options.isCurrent()) throw new Error("Undo view changed");
  options.workspace.session = canonical;
}

/** An earlier request of the Undo is lost, and the Server refuses each later one, so no answer tells what the Undo did. */
class UnknownUndoError extends Error {}

/**
 * Sends the Undo until an answer tells what it did, each time with the same idempotency key (ADR 0160). A refusal proves
 * that it changed nothing only while no earlier request is lost. A refused Command Challenge proves it for each request
 * of the key.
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
      if (historicalAcknowledgementUnavailable(error) || challengeRefused(error)
        || !(error instanceof StoryOSProtocolError) && !isNoAnswer(error)) throw error;
      if (!refusedByStoryOS(error)) {
        lost = true;
        await options.pauses.wait();
        continue;
      }
      if (commandRefusalCode(error) !== "challenge_rate_limited") {
        throw lost ? new UnknownUndoError("The result of the Author Undo is not known", { cause: error }) : error;
      }
      if (!lost) {
        if (!options.isCurrent()) throw error;
        options.onRateLimit?.();
      }
      await options.pauses.wait((error as StoryOSProtocolError).retryAfterSeconds ?? 1);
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
