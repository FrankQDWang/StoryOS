import {
  createProjectCommandChallenge,
  digestUndoLatestAuthorAction,
  getEditorSession,
  RELEASE_1_OPERATIONS,
  undoLatestAuthorAction,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ChallengeAdmissionWait } from "./challenge-admission-wait.ts";
import { historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import { challengeRefused } from "./refused-command.ts";
import type {
  EditorBaseSnapshot,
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
};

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

/** True when the Undo removed the only Chapter of the Project. */
const leavesNoChapter = (answer: UndoLatestAuthorActionResponse): boolean =>
  "project" in answer && answer.project.open.kind === "empty";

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
  /** The Server answered the Undo. The read of the Editor Session after the answer did not start. */
  onAnswer?: (answer: UndoLatestAuthorActionResponse) => void;
}): Promise<UndoLatestAuthorActionResponse | undefined> {
  if (options.projection.save_state !== "saved") {
    throw new Error("Author Undo requires a settled Editor Session");
  }
  const canonical = await getEditorSession({
    baseUrl: options.baseUrl,
    projectId: options.workspace.partition.project_scope.project_id,
    editorSessionId: options.workspace.partition.editor_session_id,
    fetchImpl: options.fetchImpl,
  });
  if (canonical.project_scope.owner_user_id
      !== options.workspace.partition.project_scope.owner_user_id
    || canonical.project_scope.project_id
      !== options.workspace.partition.project_scope.project_id
    || canonical.editor_session.editor_session_id
      !== options.workspace.partition.editor_session_id
    || canonical.base_snapshot.chapter_id
      !== options.workspace.session.base_snapshot.chapter_id
    || canonical.base_snapshot.authoritative_head_revision_id
      !== options.workspace.session.base_snapshot.authoritative_head_revision_id) {
    throw new Error("Author Undo requires the current Editor Session");
  }
  if (!options.isCurrent()) throw new Error("Undo view changed");
  options.workspace.session = canonical;
  const frontier = canonical.author_undo_frontier_sequence;
  const expectedHead = canonical.base_snapshot.authoritative_head_revision_id;
  if (!positiveU64(frontier)) return undefined;
  const flight: UndoSubmission = {
    idempotencyKey: uuidV7(options.cryptoImpl),
    correlationId: uuidV7(options.cryptoImpl),
  };
  const submit = async () => {
    const settled = await submitUndo(options, frontier, expectedHead, flight);
    options.onAnswer?.(settled);
    // A Project with no Chapter has no text for the Editor Session.
    if (settled.effect.kind === "reversal_required"
      || settled.effect.kind === "compensated" && !leavesNoChapter(settled)) {
      await refreshSessionAfterCompensation(options);
    }
    return settled;
  };
  try {
    return await submit();
  } catch (error) {
    if (!options.isCurrent() || historicalAcknowledgementUnavailable(error) || challengeRefused(error)) throw error;
    return await submit();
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
  return undoLatestAuthorAction({
    baseUrl: options.baseUrl,
    projectId: options.workspace.partition.project_scope.project_id,
    fetchImpl: options.fetchImpl,
    idempotencyKey: flight.idempotencyKey,
    antiForgery: flight.nonce,
    request,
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
