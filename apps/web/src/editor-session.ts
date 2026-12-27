import {
  createEditorSession,
  getEditorSession,
  RELEASE_1_OPERATIONS,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  AcceptProposalResponse,
  GetChapterResponse,
  GetEditorSessionResponse,
  GetProjectResponse,
  ProjectScope,
  Release1ProtocolProfile,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { EditorState, EditorWorkspace, JournalPartition, ProjectReadyState } from "./editor-types.ts";
import { moveEarlierTexts } from "./earlier-text.ts";
import { sessionWithState } from "./text-save.ts";
import type { UnsavedTexts } from "./text-owner.ts";
import { createTextReads } from "./text-reads.ts";
import { closeUnsavedTexts, openUnsavedTexts } from "./unsaved-texts.ts";
import { JOURNAL_DATABASE_VERSION } from "./journal-version.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";
import { requestResult, transactionResult } from "./indexed-db-request.ts";
import { endRepeats, openDecisionsOf, partitionRevisions, type OpenDecision } from "./journal-partitions.ts";
import { announceProjectDeleted, isProjectDeleted } from "./project-deleted.ts";
import { editsProject } from "./project-edit-lock.ts";

// No code reads or writes the last three. They stay, because a change of them needs a new version of the store.
const JOURNAL_OBJECT_STORES = Object.freeze([
  "metadata",
  "partitions",
  "payload_chains",
  "intents",
  "submission_groups",
  "transport_capsules",
  "transport_attempts",
  "protocol_observations",
  "outcome_query_attempts",
  "outcome_query_observations",
]);
const WORKING_STORES = ["intents", "payload_chains", "submission_groups"] as const;
const U64 = /^(?:0|[1-9][0-9]{0,19})$/;
// The longest wait of a load for the saves of before it (#1972). The open then goes on, and so do the saves.
const LOAD_SAVE_WAIT_MS = 3_000;
const boundedU64 = (value: unknown): value is string => typeof value === "string" && U64.test(value)
  && BigInt(value) <= 18446744073709551615n;

/** The name of the Local Edit Journal database of one Project. */
export const journalDatabaseName = (scope: ProjectScope) =>
  `storyos-local-edit-journal:${scope.owner_user_id}:${scope.project_id}`;

/** The `localStorage` key of the name of the Editor Session of one Project in this browser (ADR 0166). */
export const activeSessionKey = (scope: ProjectScope) => `active_session:${scope.owner_user_id}:${scope.project_id}`;

const storedName = (scope: ProjectScope) => globalThis.localStorage?.getItem(activeSessionKey(scope)) ?? null;
/** An editor part shows this Editor Session. The next load opens it again. */
export function nameEditorSession({ partition: { project_scope: scope, editor_session_id: id } }: EditorWorkspace): void {
  if (!editsProject(scope.project_id) || isProjectDeleted(scope.project_id)) return;
  globalThis.localStorage?.setItem(activeSessionKey(scope), id);
}

/** Creates the working-set index of each store of a new Journal. */
function createJournalWorkingIndexes(transaction: IDBTransaction) {
  for (const name of WORKING_STORES) transaction.objectStore(name).createIndex("working_partition", "working_set_partition_id");
}

export async function openJournalDatabase(
  indexedDBImpl: IDBFactory | undefined,
  scope: ProjectScope,
): Promise<IDBDatabase> {
  if (!indexedDBImpl) throw new Error("IndexedDB is unavailable");
  // An open makes the store when it is not there.
  if (isProjectDeleted(scope.project_id)) throw new Error("The Project is deleted");
  const request = indexedDBImpl.open(journalDatabaseName(scope), JOURNAL_DATABASE_VERSION);
  request.onupgradeneeded = (event) => {
    // A version 5 store has the same object stores. Its rows stay as they are, and `moveEarlierTexts` reads its texts.
    if (event.oldVersion === 5) {
      request.transaction!.objectStore("metadata").put({ key: "schema", version: JOURNAL_DATABASE_VERSION });
      return;
    }
    // A Journal of an earlier version has no upgrade path (ADR 0099). The abort keeps it, and the open fails.
    if (event.oldVersion !== 0) {
      request.transaction!.abort();
      return;
    }
    const database = request.result;
    database.createObjectStore("metadata", { keyPath: "key" });
    database.createObjectStore("partitions", { keyPath: "journal_partition_id" });
    database.createObjectStore("payload_chains", { keyPath: "payload_chain_id" })
      .createIndex("partition", "journal_partition_id", { unique: false });
    database.createObjectStore("intents", {
      keyPath: ["journal_partition_id", "local_intent_sequence"],
    }).createIndex("partition", "journal_partition_id", { unique: false });
    database.createObjectStore("submission_groups", {
      keyPath: "journal_submission_group_id",
    }).createIndex("partition", "journal_partition_id", { unique: false });
    database.createObjectStore("transport_capsules", {
      keyPath: "exact_transport_retry_capsule_id",
    }).createIndex("group", "journal_submission_group_id", { unique: false });
    database.createObjectStore("transport_attempts", {
      keyPath: "transport_attempt_id",
    }).createIndex("group", "journal_submission_group_id", { unique: false });
    database.createObjectStore("protocol_observations", {
      keyPath: "protocol_observation_id",
    }).createIndex("group", "journal_submission_group_id", { unique: false });
    database.createObjectStore("outcome_query_attempts", {
      keyPath: "outcome_query_attempt_id",
    }).createIndex("group", "journal_submission_group_id", { unique: false });
    database.createObjectStore("outcome_query_observations", {
      keyPath: "outcome_query_observation_id",
    }).createIndex("group", "journal_submission_group_id", { unique: false });
    createJournalWorkingIndexes(request.transaction!);
    request.transaction!.objectStore("metadata")
      .put({ key: "schema", version: JOURNAL_DATABASE_VERSION });
  };
  let database: IDBDatabase;
  try {
    database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
      // A page of an earlier version keeps its connection, so the upgrade waits for that page. The load enters local
      // recovery now, and the connection that opens later closes at once.
      request.onblocked = () => {
        request.onsuccess = () => request.result.close();
        reject(new Error("Local Edit Journal upgrade waits for another page"));
      };
    });
  } catch (error) {
    if (request.readyState === "done") request.result?.close();
    throw error;
  }
  if (JOURNAL_OBJECT_STORES.some((name) => !database.objectStoreNames.contains(name))) {
    database.close();
    throw new Error("Local Edit Journal schema is incompatible");
  }
  const schema = await requestResult(database.transaction("metadata", "readonly")
    .objectStore("metadata").get("schema")) as { version?: unknown } | undefined;
  if (schema?.version !== JOURNAL_DATABASE_VERSION) {
    database.close();
    throw new Error("Local Edit Journal schema is incompatible");
  }
  // Only a Project delete removes a Journal (ADR 0120). The tab closes its connection, so that the delete does not wait
  // for the tab, and it shows that the Project is deleted.
  database.onversionchange = (event) => {
    if (event.newVersion !== null) return;
    database.close();
    announceProjectDeleted(scope.project_id);
  };
  return database;
}

function partitionFrom(
  session: GetEditorSessionResponse,
  scope: ProjectScope,
  profile: Release1ProtocolProfile,
): JournalPartition {
  const binding = session.editor_session;
  const journalPartitionId = [scope.owner_user_id, scope.project_id, binding.editor_session_id,
    binding.client_session_binding_ref, binding.client_session_generation, partitionRevisions({
      client_contract_revision: binding.client_contract_revision,
      security_policy_revision: binding.security_policy_revision,
      limit_profile_revision: profile.limit_profile_revision })].join(":");
  return {
    journal_partition_id: journalPartitionId,
    project_scope: scope,
    editor_session_id: binding.editor_session_id,
    client_session_binding_ref: binding.client_session_binding_ref,
    client_session_generation: binding.client_session_generation,
    client_contract_revision: binding.client_contract_revision,
    security_policy_revision: binding.security_policy_revision,
    limit_profile_revision: profile.limit_profile_revision,
    created_at: binding.opened_at,
  };
}

type SessionCreationOptions = {
  baseUrl: string;
  project: GetProjectResponse;
  profile: Release1ProtocolProfile;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
};

function createSession({ baseUrl, project, profile, fetchImpl, cryptoImpl }: SessionCreationOptions):
  Promise<GetEditorSessionResponse> {
  return createEditorSession({ baseUrl, projectId: project.project.project_id, fetchImpl,
    idempotencyKey: uuidV7(cryptoImpl), request: {
      command_schema: RELEASE_1_OPERATIONS.createEditorSession.requestSchema,
      client_contract_revision: profile.release_identity.web_client_contract_revision,
      security_policy_revision: SECURITY_POLICY_REVISION,
      correlation_id: uuidV7(cryptoImpl),
    } });
}

async function validateSession(
  value: unknown,
  scope: ProjectScope,
  chapter: GetChapterResponse,
  profile: Release1ProtocolProfile,
  cryptoImpl: Crypto,
): Promise<GetEditorSessionResponse> {
  const candidate = value as {
    project_scope?: { owner_user_id?: unknown; project_id?: unknown };
    editor_session?: {
      editor_session_id?: unknown;
      client_session_binding_ref?: unknown;
      client_session_generation?: unknown;
      client_contract_revision?: unknown;
      security_policy_revision?: unknown;
      disposition?: unknown;
    };
    base_snapshot?: {
      chapter_id?: unknown;
      project_activity_position?: unknown;
      authoritative_head_revision_id?: unknown;
      proposal_head_revision_ids?: unknown;
      target_refs?: unknown;
      observed_ownership_partition?: unknown;
      materialized_revision?: {
        revision_id?: unknown;
        body?: unknown;
        blocks?: unknown;
      };
      materialized_payload_digest?: {
        algorithm?: unknown; profile?: unknown; value_hex_lowercase?: unknown;
      };
    };
  };
  const binding = candidate?.editor_session;
  const base = candidate?.base_snapshot;
  const basePosition = base?.project_activity_position;
  const currentPosition = chapter.project_activity_position;
  if (candidate?.project_scope?.owner_user_id !== scope.owner_user_id
    || candidate?.project_scope?.project_id !== scope.project_id
    || !binding?.editor_session_id || !binding.client_session_binding_ref
    || !boundedU64(binding.client_session_generation)
    || binding.client_contract_revision !== profile.release_identity.web_client_contract_revision
    || binding.security_policy_revision !== SECURITY_POLICY_REVISION
    || binding.disposition !== "open"
    || base?.chapter_id !== chapter.chapter.chapter_id
    || base?.materialized_revision?.revision_id !== chapter.chapter.current_revision.revision_id
    || base?.authoritative_head_revision_id !== base?.materialized_revision?.revision_id
    || base?.materialized_revision?.body !== chapter.chapter.current_revision.body
    || JSON.stringify(base?.materialized_revision?.blocks)
      !== JSON.stringify(chapter.chapter.current_revision.blocks)
    || !boundedU64(basePosition)
    || !boundedU64(currentPosition)
    || BigInt(basePosition) > BigInt(currentPosition)
    || base?.observed_ownership_partition !== "authoritative"
    || JSON.stringify(base?.target_refs)
      !== JSON.stringify([`manuscript:${base?.chapter_id as string}`])
    || !Array.isArray(base?.proposal_head_revision_ids)
    || base.proposal_head_revision_ids.length !== 0
    || base?.materialized_payload_digest?.algorithm !== "sha256"
    || base?.materialized_payload_digest?.profile !== "storyos.canonical-payload.sha256.v1"
    || !/^[0-9a-f]{64}$/.test(
      (base?.materialized_payload_digest?.value_hex_lowercase ?? "") as string,
    )
    || !Number.isSafeInteger(profile.max_json_string_utf8_bytes)
    || profile.max_json_string_utf8_bytes <= 0
    || new TextEncoder().encode((base?.materialized_revision?.body ?? "") as string).byteLength
      > profile.max_json_string_utf8_bytes) throw new Error("Editor Session binding mismatch");
  const session = value as GetEditorSessionResponse;
  const validatedBase = session.base_snapshot;
  const bytes = new TextEncoder().encode(validatedBase.materialized_revision.body);
  const digest = new Uint8Array(await cryptoImpl.subtle.digest("SHA-256", bytes));
  const digestHex = [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  if (digestHex !== validatedBase.materialized_payload_digest.value_hex_lowercase) {
    throw new Error("Editor Session base Snapshot digest mismatch");
  }
  return session;
}
type EditorWorkspaceOptions = {
  baseUrl: string;
  project: GetProjectResponse;
  profile: Release1ProtocolProfile;
  fetchImpl?: typeof fetch;
  indexedDBImpl?: IDBFactory;
  cryptoImpl?: Crypto;
};

/**
 * The Editor Session of an open. The read of a stored Session needs only the Scope of the Project. `finish` creates a
 * Session when the browser has none that the Chapter can use, and validates it against the Chapter and `project`, by default
 * the Project of the start.
 */
export interface EditorWorkspaceOpening {
  finish(chapter: GetChapterResponse, project?: GetProjectResponse): Promise<OpenedEditorWorkspace>;
  /** Closes the Journal when the open stops before `finish`. The promise ends after the Session read ended. */
  abandon(): Promise<void>;
}

export interface OpenedEditorWorkspace {
  editor: EditorState;
  /** The Chapter of the editor: the Chapter read, or the later base of the Editor Session. */
  chapter: GetChapterResponse;
  /** The Chapter is at the base of a decision with no known result, and the Server has a later Revision (#2562). */
  atDecision?: true;
}

/**
 * The owner of the unsaved text of the Project (#2689). At its first open, the text of a page of before goes into
 * 本地恢复内容, and then the next editor gets a new Editor Session.
 */
export function openProjectTexts({ baseUrl, project: { project_scope: scope }, fetchImpl = globalThis.fetch,
  indexedDBImpl = globalThis.indexedDB, cryptoImpl = globalThis.crypto }: Omit<EditorWorkspaceOptions, "profile">): Promise<UnsavedTexts> {
  let hasUnread = false;
  return openUnsavedTexts({ baseUrl, scope, fetchImpl, cryptoImpl, reads: createTextReads(baseUrl, scope.project_id),
    hasUnread: () => hasUnread, openDatabase: async () => {
      const database = await openJournalDatabase(indexedDBImpl, scope);
      try {
        const { moved, unread } = await moveEarlierTexts(database, storedName(scope));
        if (moved) globalThis.localStorage?.setItem(activeSessionKey(scope), "");
        hasUnread ||= unread;
      } catch (error) {
        database.close();
        throw error;
      }
      return database;
    } });
}

/**
 * Opens the texts and reads the stored Editor Session at once, so that the read is in flight with the Chapter read. At a load
 * it comes after the saves of before the load, because it then has their base (#1972). It writes no text.
 */
export function startEditorWorkspace(options: EditorWorkspaceOptions): EditorWorkspaceOpening {
  const {
    baseUrl, project, profile, fetchImpl = globalThis.fetch,
    indexedDBImpl = globalThis.indexedDB, cryptoImpl = globalThis.crypto,
  } = options;
  const scope = project.project_scope;
  const started = (async () => {
    const texts = await openProjectTexts(options);
    if (texts.snapshot().session === undefined) await texts.sentEnds(LOAD_SAVE_WAIT_MS);
    const name = storedName(scope);
    const read = !name ? undefined : await getEditorSession({ baseUrl, projectId: scope.project_id, editorSessionId: name, fetchImpl })
      // A failed request changes nothing of the stored Session, and the next load tries again.
      .catch((error: unknown) => { if (!endRepeats(error)) throw error; });
    return { texts, read: read ?? undefined,
      database: await openJournalDatabase(indexedDBImpl, scope) };
  })();
  // `finish` tells a failure.
  started.catch(() => {});
  return {
    finish: async (chapter, now = project) => {
      let database: IDBDatabase | undefined;
      try {
        const start = await started;
        database = start.database;
        const opened = await finishEditorWorkspace(start, { baseUrl, project: now, chapter, profile, fetchImpl, cryptoImpl });
        if (opened.editor.kind !== "editor-in-other-tab") return opened;
        // Another tab took the edit during the open (ADR 0166). That tab has the texts and makes the Session.
        await closeUnsavedTexts();
        database.close();
        return opened;
      } catch (error) {
        database?.close();
        return { editor: { kind: "editor-read-only-recovery", code: "local_journal_unavailable", error }, chapter };
      }
    },
    abandon: () => started.then(({ database }) => { database.close(); }, () => {}),
  };
}

/** Opens the editor on `chapter`, the Current Chapter of the Server. */
export async function openEditorWorkspace(options: EditorWorkspaceOptions & {
  chapter: GetChapterResponse;
}): Promise<EditorState> {
  return (await startEditorWorkspace(options).finish(options.chapter)).editor;
}

/**
 * The open of the Project after an applied Acceptance whose response has the Editor Session state of the editor of
 * `state`, with no read of the Editor Session (ADR 0106). It gives `undefined` when the response does not fit the editor:
 * another Project, another Current Chapter, another Editor Session, the Snapshot identity of the earlier base, or a base that
 * is not on the Revision of the response. The page then opens the Project again, as after a response with no state.
 * The response has the Project title and no Project revision, so the open takes no Project field from it: the owner of
 * the Project fields of the page takes a rename of another tab from the read after its Activity event.
 */
export async function acceptedProjectState(state: ProjectReadyState, accepted: AcceptProposalResponse)
  : Promise<ProjectReadyState | undefined> {
  const { editor, profile } = state;
  const served = accepted.editor_session_state ?? undefined;
  const { effect } = accepted;
  const open = accepted.project.open;
  const current = editor.kind === "editor-ready" ? editor.texts.snapshot().session : undefined;
  if (editor.kind !== "editor-ready" || current === undefined || served === undefined || effect.kind !== "applied"
    || accepted.project.project_id !== state.project.project.project_id
    || open.kind !== "current_chapter" || open.current_chapter_id !== state.chapter.chapter.chapter_id
    || JSON.stringify(served.editor_session) !== JSON.stringify(current.editor_session)
    // A new base has a new Snapshot identity.
    || served.base_snapshot.snapshot_id === current.base_snapshot.snapshot_id) {
    return undefined;
  }
  const chapter: GetChapterResponse = { ...state.chapter, project_activity_position: effect.project_activity_position,
    chapter: { ...state.chapter.chapter, current_revision: effect.authoritative_revision } };
  try {
    // The open has the checks of a read of the Editor Session: among them, the base is the Revision of the response.
    const session = await validateSession(sessionWithState(current, served), state.project.project_scope,
      chapter, profile, editor.cryptoImpl);
    const { reads: _earlierReads, ...rest } = state;
    return { ...rest, chapter, editor: { ...editor, session, openDecision: await stopsInput(editor) } };
  } catch {
    return undefined;
  }
}

/** The place of the base of `value` among the activities of the Project. */
const positionOf = (value: GetEditorSessionResponse) => BigInt(value.base_snapshot.project_activity_position);

/** The Chapter read `chapter` at the base of the Editor Session `value` of the same Chapter. */
const chapterAtBase = (chapter: GetChapterResponse, { base_snapshot: base }: GetEditorSessionResponse): GetChapterResponse =>
  ({ ...chapter, project_activity_position: base.project_activity_position,
    chapter: { ...chapter.chapter, current_revision: base.materialized_revision } });

/** True when the store has a decision with no known result, also a Withdrawal: only its retry settles it (#2562). */
export const hasStoredDecision = async (workspace: Pick<EditorWorkspace, "database" | "partition">, withdrawals = true): Promise<boolean> =>
  (await openDecisionsOf(workspace.database, workspace.partition.journal_partition_id, withdrawals)).length > 0;

/** The editor of the open tells an Acceptance or a Rejection with no known result. A Withdrawal does not stop its input. */
const stopsInput = (workspace: Pick<EditorWorkspace, "database" | "partition">) => hasStoredDecision(workspace, false);

async function finishEditorWorkspace({ texts, database, read }: { texts: UnsavedTexts; database: IDBDatabase;
  read: GetEditorSessionResponse | undefined }, { project, chapter, ...options }: SessionCreationOptions & { chapter: GetChapterResponse })
  : Promise<OpenedEditorWorkspace> {
  const { profile, cryptoImpl } = options;
  const scope = project.project_scope;
  const valid = (session: unknown, at: GetChapterResponse) => validateSession(session, scope, at, profile, cryptoImpl);
  // An answer before its check can have no part.
  const hasPlace = (value: GetEditorSessionResponse) => boundedU64(value.base_snapshot?.project_activity_position);
  const laterBase = (value: GetEditorSessionResponse) => value.base_snapshot?.chapter_id === chapter.chapter.chapter_id
    && hasPlace(value) && positionOf(value) > BigInt(chapter.project_activity_position);
  /** The stored Session at the Chapter that it can show, or `undefined` when the Chapter needs a new one (ADR 0107, ADR 0166). */
  const reuse = async () => {
    // A save of this page can end between the two reads of the open.
    const live = texts.snapshot().session;
    const own = read !== undefined && live?.editor_session.editor_session_id === read.editor_session?.editor_session_id
      && hasPlace(read) && positionOf(live!) > positionOf(read) ? live : read;
    if (own?.base_snapshot?.chapter_id !== chapter.chapter.chapter_id) return undefined;
    const decisions = async (withdrawals: boolean) => own.editor_session === undefined ? []
      : openDecisionsOf(database, partitionFrom(own, scope, profile).journal_partition_id, withdrawals);
    const isHere = ({ chapter_id: id = own.base_snapshot.chapter_id }: OpenDecision) => id === own.base_snapshot.chapter_id;
    // A decision of another Chapter has no card here for its retry: another tab deleted its Chapter, and the Server moved
    // the Session (#2606), or the author left the Chapter. In a new Session, the card in its Chapter takes a new decision.
    if (!(await decisions(true)).every(isHere)) return undefined;
    const same = own.base_snapshot.materialized_revision?.revision_id === chapter.chapter.current_revision.revision_id;
    // An open decision keeps its base until its retry: the Chapter shows there (#2562). A Withdrawal does not when text
    // waits: at the earlier base each save has a conflict and opens the page again.
    const atDecision = !same && !laterBase(own)
      && (await decisions(texts.snapshot().texts.length === 0)).some(isHere);
    if (!same && !laterBase(own) && !atDecision) return undefined;
    const at = same && !laterBase(own) ? chapter : chapterAtBase(chapter, own);
    return { session: await valid(own, at), chapter: at, ...atDecision ? { atDecision } : {} };
  };
  // A Session that fails its check fails it at each load.
  let opened = await reuse().catch((error: unknown) => { if (!endRepeats(error)) throw error; });
  const taken = (): OpenedEditorWorkspace => ({ editor: { kind: "editor-in-other-tab" }, chapter });
  if (opened === undefined) {
    if (!editsProject(scope.project_id)) return taken();
    const created = await createSession({ ...options, project });
    // A save of a second browser between the Chapter read and the creation gives the new Editor Session a later base.
    const at = laterBase(created) ? chapterAtBase(chapter, created) : chapter;
    opened = { session: await valid(created, at), chapter: at };
  }
  const { session, ...place } = opened;
  const partition = partitionFrom(session, scope, profile);
  // The decisions compare the row of the partition.
  const transaction = database.transaction("partitions", "readwrite");
  const partitions = transaction.objectStore("partitions");
  const existing = await requestResult(partitions.get(partition.journal_partition_id));
  if (existing === undefined) partitions.add(partition);
  await transactionResult(transaction);
  if (existing !== undefined && JSON.stringify(existing) !== JSON.stringify(partition)) {
    throw new Error("Local Edit Journal partition is corrupt");
  }
  const openDecision = await stopsInput({ database, partition });
  if (!editsProject(scope.project_id)) return taken();
  return { ...place, editor: { kind: "editor-ready", database, partition, session, cryptoImpl, texts, openDecision } };
}
