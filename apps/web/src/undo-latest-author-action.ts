import {
  createProjectCommandChallenge,
  digestUndoLatestAuthorAction,
  getEditorSession,
  RELEASE_1_OPERATIONS,
  undoLatestAuthorAction,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ChallengeAdmissionWait } from "./challenge-admission-wait.ts";
import { historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import { challengeRefused, refusedByStoryOS } from "./refused-command.ts";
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

type UndoSubmission = {
  idempotencyKey: string;
  correlationId: string;
  nonce?: string;
  /** A request of this Undo went out, and no answer proves that the Server changed nothing. */
  open?: boolean;
};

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

export async function undoOwnedLatestAuthorAction(options: {
  workspace: EditorReadyState;
  /** The projection that the editor shows when the Undo starts. */
  projection: PendingEditProjection;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  isCurrent: () => boolean;
  challengeAdmission: ChallengeAdmissionWait;
  onChallengeWait: () => void;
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
}): Promise<UndoLatestAuthorActionResponse | UndoUnchanged | undefined> {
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
  const flight: UndoSubmission = {
    idempotencyKey: uuidV7(options.cryptoImpl),
    correlationId: uuidV7(options.cryptoImpl),
  };
  const submit = async () => {
    const settled = await submitUndo(options, frontier, expectedHead, flight);
    options.onAnswer?.(settled);
    if (settled.effect.kind === "conflicted") return { unchanged: true, earlierBase: true } as const;
    // The reopen at another Chapter installs its own base, so the page keeps the base of its Chapter until then.
    if (settled.effect.kind === "reversal_required"
      || settled.effect.kind === "compensated" && !leavesChapter(settled, base.chapter_id)) {
      await refreshSessionAfterCompensation(options);
    }
    return settled;
  };
  const ended = (error: unknown): UndoUnchanged => {
    if (flight.open || !options.isCurrent() || historicalAcknowledgementUnavailable(error)) throw error;
    return UNCHANGED;
  };
  try {
    return await submit();
  } catch (error) {
    if (!options.isCurrent() || historicalAcknowledgementUnavailable(error) || challengeRefused(error)) return ended(error);
    return await submit().catch(ended);
  }
}

async function refreshSessionAfterCompensation(options: {
  workspace: EditorWorkspace;
  baseUrl: string;
  fetchImpl: typeof fetch;
  isCurrent: () => boolean;
}): Promise<void> {
  const canonical = await getEditorSession({
    baseUrl: options.baseUrl,
    projectId: options.workspace.partition.project_scope.project_id,
    editorSessionId: options.workspace.partition.editor_session_id,
    fetchImpl: options.fetchImpl,
  });
  if (!options.isCurrent()) throw new Error("Undo view changed");
  await installAuthoritativeBaseSnapshot(options.workspace, canonical.base_snapshot);
  if (!options.isCurrent()) throw new Error("Undo view changed");
  options.workspace.session = canonical;
}

async function submitUndo(
  options: {
    workspace: EditorWorkspace;
    baseUrl: string;
    fetchImpl: typeof fetch;
    cryptoImpl: Crypto;
    isCurrent: () => boolean;
    challengeAdmission: ChallengeAdmissionWait;
    onChallengeWait: () => void;
    onSend?: () => void;
  },
  frontier: string,
  expectedHead: string,
  flight: UndoSubmission,
): Promise<UndoLatestAuthorActionResponse> {
  const request = undoRequest(options.workspace, frontier, expectedHead, flight.correlationId);
  if (flight.nonce === undefined) {
    const challenge = await options.challengeAdmission.retry(async () => createProjectCommandChallenge({
      baseUrl: options.baseUrl,
      projectId: options.workspace.partition.project_scope.project_id,
      fetchImpl: options.fetchImpl,
      request: {
        method: RELEASE_1_OPERATIONS.undoLatestAuthorAction.method,
        route_template: RELEASE_1_OPERATIONS.undoLatestAuthorAction.routeTemplate,
        command_schema: request.command_schema,
        canonical_command_digest: await digestUndoLatestAuthorAction(
          request,
          options.cryptoImpl,
        ),
        idempotency_key: flight.idempotencyKey,
      },
    }), options.onChallengeWait);
    if (challenge === undefined) throw new Error("Undo view changed");
    flight.nonce = challenge.nonce;
  }
  // An abandoned Undo is never sent, also when its Challenge request completed after the abandon.
  if (!options.isCurrent()) throw new Error("Undo view changed");
  const lost = flight.open;
  flight.open = true;
  options.onSend?.();
  return undoLatestAuthorAction({
    baseUrl: options.baseUrl,
    projectId: options.workspace.partition.project_scope.project_id,
    fetchImpl: options.fetchImpl,
    idempotencyKey: flight.idempotencyKey,
    antiForgery: flight.nonce,
    request,
  }).catch((error: unknown) => {
    // A refusal of the repeat says nothing about a first request that was lost.
    if (!lost && refusedByStoryOS(error)) flight.open = false;
    throw error;
  });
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
