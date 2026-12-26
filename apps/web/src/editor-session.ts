import { createJournalWorkingIndexes } from "./journal-working-set.ts";
import {
  createEditorSession,
  createProjectCommandChallenge,
  digestCreateEditorSession,
  getEditorSession,
  getManuscriptTree,
  RELEASE_1_OPERATIONS,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  AcceptProposalResponse,
  CreateEditorSessionRequest,
  CreateProjectCommandChallengeResponse,
  GetChapterResponse,
  GetEditorSessionResponse,
  GetManuscriptTreeResponse,
  GetProjectResponse,
  ProjectScope,
  Release1ProtocolProfile,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  EditorState,
  EditorWorkspace,
  JournalPartition,
  JournalSubmissionGroup,
  ProjectReadyState,
  ShownText,
} from "./editor-types.ts";
import { queryLostOutcome, sessionWithState } from "./author-edit-submission.ts";
import {
  JOURNAL_DATABASE_VERSION,
  JOURNAL_OBJECT_STORES,
  appendAuthorEdit,
  journalHasOpenWork,
  openCandidateTexts,
  readJournalSnapshot,
  rebuildPendingProjection,
  validateJournalSnapshot,
} from "./local-edit-journal.ts";
import { stoppedFetch } from "./decision-request-limit.ts";
import { blocksOnCurrent, candidateConflicts, hasStoppedSave, keepCandidateText, namedBlockIds, notApplied, stepsOnCurrent,
  type EarlierBaseText } from "./earlier-base-catch-up.ts";
import { catchUpLimit } from "./author-edit-limit.ts";
import { flattenChapterBody, paragraphsEqual } from "./manuscript-doc.ts";
import { closeRemovedChapterWork } from "./removed-chapter-work.ts";
import { SECURITY_POLICY_REVISION, uuidV7 } from "./client-identity.ts";
import { requestResult, transactionResult } from "./indexed-db-request.ts";
import {
  holdsEditorSessionLock, lockEditorSession, lockStoredEditorSession, releaseEarlierEditorSessions, releaseEditorSession,
} from "./editor-session-lock.ts";
import {
  clientRevisions, endRepeats, endSessionCopy, endTakeOver, partitionHasOpenDecision, partitionRevisions,
  scanClosedTabs, takeOverClosedTab, takeStoredSession, type PartitionMark, type TakeOver,
} from "./closed-tab-work.ts";
import { closedByRemoval, partitionMarkKey, partitionSeenKey, retainedRecoverySequences, unsavedText,
  type EarlierJournalText, type OpenProposalText } from "./local-recovery-record.ts";
import { groupNeverSent } from "./protected-transport-capsule.ts";
import {
  claimVersion5Session, freezeUnsentVersion5Groups, listedVersion5Session, recordSessionTransfer,
  releaseVersion5Session, retainVersion5PartitionText, upgradeVersion5Journal,
  type Version5Session,
} from "./journal-version-5-upgrade.ts";
import { announceProjectDeleted, isProjectDeleted } from "./project-deleted.ts";

export {
  freezeOneIntentSubmission,
  submitOnePendingAuthorEdit,
} from "./author-edit-submission.ts";
export { appendAuthorEdit, rebuildPendingProjection } from "./local-edit-journal.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const U64 = /^(?:0|[1-9][0-9]{0,19})$/;
// The longest wait of a load for the outcome Queries of its groups (#1972). A Query with no answer in this time stops,
// and its group stays unknown, so the open goes on with no command of the Session.
const LOAD_OUTCOME_WAIT_MS = 3_000;
const boundedU64 = (value: unknown): value is string => typeof value === "string" && U64.test(value)
  && BigInt(value) <= 18446744073709551615n;

/** The name of the Local Edit Journal database of one Project. */
export const journalDatabaseName = (scope: ProjectScope) =>
  `storyos-local-edit-journal:${scope.owner_user_id}:${scope.project_id}`;

/** The `sessionStorage` key of the active Editor Session of one Project in this tab. */
export const activeSessionKey = (scope: ProjectScope) => `active_session:${scope.owner_user_id}:${scope.project_id}`;

export async function openJournalDatabase(
  indexedDBImpl: IDBFactory | undefined,
  scope: ProjectScope,
  cryptoImpl: Crypto,
  maxJsonStringUtf8Bytes: number,
): Promise<IDBDatabase> {
  if (!indexedDBImpl) throw new Error("IndexedDB is unavailable");
  const request = indexedDBImpl.open(journalDatabaseName(scope), JOURNAL_DATABASE_VERSION);
  request.onupgradeneeded = (event) => {
    // A version 5 Journal has the writer fields of before ADR 0107. The upgrade removes them from each row, also from
    // the partition row, and keeps the frozen requests.
    if (event.oldVersion === 5) {
      upgradeVersion5Journal(request.transaction!);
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
  try {
    await freezeUnsentVersion5Groups(database, cryptoImpl);
    await retainVersion5PartitionText(database, cryptoImpl, maxJsonStringUtf8Bytes);
  } catch (error) {
    database.close();
    throw error;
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

/** An Editor Session creation and its Challenge request, which starts at once (#1899). */
type SessionCreation = {
  request: CreateEditorSessionRequest;
  idempotencyKey: string;
  challenge: Promise<CreateProjectCommandChallengeResponse>;
  /** True after the creation request went out with the Challenge, so that no other creation uses it. */
  sent?: boolean;
};

function prepareSessionCreation({ baseUrl, project, profile, fetchImpl, cryptoImpl }: SessionCreationOptions):
  SessionCreation {
  const request: CreateEditorSessionRequest = {
    command_schema: RELEASE_1_OPERATIONS.createEditorSession.requestSchema,
    client_contract_revision: profile.release_identity.web_client_contract_revision,
    security_policy_revision: SECURITY_POLICY_REVISION,
    correlation_id: uuidV7(cryptoImpl),
  };
  const idempotencyKey = uuidV7(cryptoImpl);
  const challenge = digestCreateEditorSession(request, cryptoImpl).then((canonicalCommandDigest) =>
    createProjectCommandChallenge({
      baseUrl,
      projectId: project.project.project_id,
      request: {
        method: RELEASE_1_OPERATIONS.createEditorSession.method,
        route_template: RELEASE_1_OPERATIONS.createEditorSession.routeTemplate,
        command_schema: request.command_schema,
        canonical_command_digest: canonicalCommandDigest,
        idempotency_key: idempotencyKey,
      },
      fetchImpl,
    }));
  // An open that stops before the creation does not use the Challenge.
  challenge.catch(() => {});
  return { request, idempotencyKey, challenge };
}

async function createSession(creation: SessionCreation, options: SessionCreationOptions):
  Promise<GetEditorSessionResponse> {
  const challenge = await creation.challenge;
  creation.sent = true;
  return createEditorSession({
    baseUrl: options.baseUrl, projectId: options.project.project.project_id, request: creation.request,
    idempotencyKey: creation.idempotencyKey, antiForgery: challenge.nonce, fetchImpl: options.fetchImpl,
  });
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
  /** False keeps the Challenge of a Session creation until `finish`. */
  earlyChallenge?: boolean;
  /** True for an open that takes over a closed tab when no Session is stored (ADR 0122). */
  takeOver?: boolean;
  /** The creation of an earlier start of the same load that no request used. */
  creation?: SessionCreation | undefined;
  /** The text that the page of the reopen shows of its Chapter. */
  shown?: ShownText | undefined;
  /** The tree read of the same open. */
  tree?: Promise<GetManuscriptTreeResponse> | undefined;
};

/** The Chapter of the stored Editor Session that a load or a reopen opens instead of the Current Chapter. */
export interface OtherChapter {
  chapterId: string;
  editorSessionId: string;
  revisionId?: string;
  /** At a later Revision, the open goes to the Current Chapter of the other tab. */
  leavesLater?: true;
  withoutCommand?: true;
  /** The Session has a decision with no known result (#2562). */
  atDecision?: true;
}

/**
 * The Editor Session of an open. The read of a stored Session needs only the Scope of the Project. `finish` creates a
 * Session when the tab has none, and validates the Session against the Chapter and `project`, by default the Project of
 * the start.
 */
export interface EditorWorkspaceOpening {
  /** `leaves` tells that the Chapter of an `OtherChapter` with `leavesLater` is at a later Revision. */
  finish(chapter: GetChapterResponse, project?: GetProjectResponse, shown?: ShownText, leaves?: boolean)
    : Promise<OpenedEditorWorkspace>;
  /**
   * The stored Editor Session and the Chapter of its base, when that Chapter is not `currentChapterId` and the Session
   * has text that can catch up on it, or `keep` tells that the tab keeps its Chapter: another tab set another Chapter
   * current (ADR 0107). For an Author Edit group that needs a reconfirmation, `revisionId` is the Revision
   * of the Server base of the Session: the Chapter goes back only at that Revision, so Set Current Chapter does not
   * move the base past the group. Input in a candidate that did not go has the same rule, and `leavesLater`: the Server
   * takes it only at that Revision. For a group with an unknown result, `withoutCommand` tells that the tab opens the
   * Chapter with no Set Current Chapter (#1972). A decision with no known result does the same (#2562).
   */
  otherChapter(currentChapterId: string, shown?: ShownText, keep?: boolean)
    : Promise<OtherChapter | undefined>;
  /**
   * Closes the Journal when the open stops before `finish`, and ends the lock of a taken Session. The promise ends after
   * the Session read ended.
   */
  abandon(): Promise<void>;
  /** The closed tab that this open takes over (ADR 0122). */
  taken(): Promise<TakeOver | undefined>;
  /**
   * Ends a take-over that did not open, by the class of `error` (`endTakeOver`), and gives the open of the same load
   * with no take-over. That open uses the creation Challenge of this open when no request used it.
   */
  leave(error: unknown): Promise<EditorWorkspaceOpening>;
}

export interface OpenedEditorWorkspace {
  editor: EditorState;
  /** The Chapter of the editor: the Chapter read, or the later base of a new Editor Session. */
  chapter: GetChapterResponse;
  /** The Chapter is at the base of a decision with no known result, and the Server has a later Revision (#2562). */
  atDecision?: true;
}

type EditorSessionStart =
  | { kind: "started"; database: IDBDatabase; active: string | null | undefined; sessionValue: unknown;
    creation: SessionCreation | undefined; claimed?: Version5Session; taken?: TakeOver }
  | { kind: "failed"; database: IDBDatabase | undefined; error: unknown; claimed?: Version5Session;
    taken?: TakeOver; creation?: SessionCreation | undefined };

/** Opens the Journal and reads the stored Editor Session at once, so that the read is in flight with the Chapter read. */
export function startEditorWorkspace(options: EditorWorkspaceOptions): EditorWorkspaceOpening {
  const {
    baseUrl, project, profile, fetchImpl = globalThis.fetch,
    indexedDBImpl = globalThis.indexedDB, cryptoImpl = globalThis.crypto, earlyChallenge = true, takeOver = false,
  } = options;
  const scope = project.project_scope;
  const currentChapterId = project.project.open.kind === "current_chapter" ? project.project.open.current_chapter_id
    : undefined;
  const max = profile.max_json_string_utf8_bytes;
  // One read of the tree for each open. Only the Server tells that a Chapter is deleted (#2606).
  let tree: Promise<GetManuscriptTreeResponse> | undefined;
  const readTree = () => tree ??= getManuscriptTree({ baseUrl, projectId: scope.project_id, fetchImpl });
  /**
   * Closes the work of the stored Session in its Chapter `chapterId` when the Chapter is deleted (#2606). The Session
   * cannot save there also when the Chapter came back, because the delete moved the base of the Session. A save or a
   * decision with no known result stays open. Then its text goes to local recovery, and `leaves` tells the tab to leave
   * the Session. `session` is the read of the Session to go on with: with no open work, no group keeps the Journal base,
   * so it is `served`, the read of the Server, or the later read of a close that found a saved group.
   */
  const leavesDeletedChapter = async (database: IDBDatabase, value: unknown, { chapterId, moved, served }: {
    chapterId: unknown; moved: boolean; served: unknown;
  }) => {
    const stored = await storedWorkspace(database, value, scope, profile, cryptoImpl);
    const works = async () => await journalHasOpenWork(stored) || await hasStoredDecision(stored);
    const read = stored.session;
    const done = () => ({ leaves: false, session: stored.session === read ? served : stored.session });
    if (!await works()) return done();
    const currentTree = () => options.tree ?? readTree();
    await closeRemovedChapterWork(stored, { own: { shown: options.shown, left: moved ? chapterId : undefined },
      readTree: currentTree, closeKeys: closeKeysOf(stored, { baseUrl, fetchImpl, cryptoImpl }) });
    if (!await works()) return done();
    if (!moved && (await currentTree()).volumes.some((volume) =>
      volume.chapters.some((chapter) => chapter.chapter_id === chapterId))) {
      return { leaves: false, session: stored.session === read ? value : stored.session };
    }
    await scanClosedTabs(database, cryptoImpl, max, { choose: false, revisions: clientRevisions(profile),
      own: stored.partition.editor_session_id });
    return { leaves: true, session: undefined };
  };
  const started = (async (): Promise<EditorSessionStart> => {
    let database: IDBDatabase | undefined;
    let claimed: Version5Session | undefined;
    let taken: TakeOver | undefined;
    let creation: SessionCreation | undefined;
    try {
      const sessionKey = activeSessionKey(scope);
      const stored = globalThis.sessionStorage
        ? globalThis.sessionStorage.getItem(sessionKey) : undefined;
      // The creation waits for the Chapter read (#1884), and its Challenge starts with that read (#1899).
      creation = options.creation ?? (!stored && earlyChallenge
        ? prepareSessionCreation({ baseUrl, project, profile, fetchImpl, cryptoImpl }) : undefined);
      database = await openJournalDatabase(indexedDBImpl, scope, cryptoImpl, profile.max_json_string_utf8_bytes);
      // A tab with no stored Editor Session opens a Session of the rows of an upgraded version 5 Journal.
      const choice = await claimVersion5Session(database, stored);
      claimed = choice.claimed;
      // A Session whose lock this page did not hold has no editor in this page, so this open is a load of it.
      let loaded = choice.active ? !holdsEditorSessionLock(choice.active) : false;
      // A Session that another page writes with is not this page's Session, so the open creates one. A scan of a new
      // tab is not such a page (ADR 0122).
      let active = choice.active && !await lockStoredEditorSession(choice.active) ? null : choice.active;
      // With the lock, the load first removes what a scan wrote for its Session, so each decision of the open sees the
      // Journal of before the scan (ADR 0122). A stored Session whose text an earlier open copied to a later Session
      // goes on in that Session: a Session of version 5 rows (#1965), or a Session that a page left and then stopped
      // before it stored the later Session.
      const next = (editorSessionId: string) => takeStoredSession(database!, editorSessionId,
        `${scope.owner_user_id}:${scope.project_id}:${editorSessionId}:`, clientRevisions(profile));
      // The Chapter of the stored Session.
      let chapterId: unknown;
      const take = async () => {
        const taking = active ? await next(active) : undefined;
        chapterId = taking?.chapterId;
        return taking?.next;
      };
      for (let target = await take(); target !== undefined; target = await take()) {
        loaded = target !== "unavailable" && !holdsEditorSessionLock(target);
        active = target !== "unavailable" && await lockStoredEditorSession(target) ? target : null;
        // The target has the text, so its text goes to local recovery when it does not open.
        claimed = active ? await listedVersion5Session(database, active) ?? claimed : claimed;
      }
      // A load with no Session examines the closed tabs. With no stored Session and no Session of version 5 rows, it
      // takes over the closed tab with the newest record, as a reload of that tab (ADR 0122).
      if (!stored || !active) {
        taken = await takeOverClosedTab(database, cryptoImpl, profile.max_json_string_utf8_bytes,
          { choose: takeOver && !stored && !choice.active, revisions: clientRevisions(profile),
            chapterId: currentChapterId });
        if (taken !== undefined) {
          active = taken.editor_session_id;
          loaded = true;
        }
      }
      // A stored Session read changes nothing on the Server, so it runs with the Chapter read.
      let sessionValue: unknown = active
        ? await getEditorSession({ baseUrl, projectId: scope.project_id,
          editorSessionId: active, fetchImpl })
        : undefined;
      let served = sessionValue;
      const moved = chapterId !== (served as GetEditorSessionResponse | undefined)?.base_snapshot?.chapter_id;
      // At a load, the open asks the outcome of each group that went out with no known result before the Chapter
      // choice and before each command of the Session (#1972). A failed Query keeps the group unknown.
      if (active && loaded) {
        const stored = await storedWorkspace(database, sessionValue, scope, profile, cryptoImpl).catch(() => undefined);
        const read = stored?.session;
        await settleLostGroups(stored, { baseUrl, fetchImpl, cryptoImpl }).catch(() => undefined);
        // A settlement of an applied group reads the Editor Session again. That read is later than the read above,
        // which can come before the Server applied the group.
        if (stored !== undefined && stored.session !== read) sessionValue = served = stored.session;
        // A group that stays unknown keeps the Journal base. The group can have moved the Server base, and that later
        // base drops the records of the group, so the page shows them as saved and does not settle them.
        else if (stored !== undefined && await lostGroupResult(stored).catch(() => undefined) === "unknown") {
          sessionValue = stored.session;
        }
      }
      const elsewhere = chapterId !== undefined && (moved || chapterId !== currentChapterId);
      if (active && elsewhere) {
        const left = await leavesDeletedChapter(database, sessionValue, { chapterId, moved, served }).catch(() => undefined);
        if (left?.leaves) active = null;
        if (left !== undefined) sessionValue = left.session;
      }
      // The collection never takes a saved group with no installed base, so its partition gets no more input (ADR 0160).
      // Only the Queries above make such a group.
      const last = active && (loaded || elsewhere) ? await storedWorkspace(database, sessionValue, scope, profile, cryptoImpl, true)
        .catch(() => undefined) : undefined;
      if (last?.groups.some(({ settlement }) => settlement.kind === "applied_receipt_settled"
        && settlement.installed_base_snapshot === undefined) === true) {
        await scanClosedTabs(database, cryptoImpl, max, { choose: false, revisions: clientRevisions(profile), own: active });
        active = null;
        sessionValue = undefined;
      }
      return { kind: "started", database, active, sessionValue, creation, ...(claimed ? { claimed } : {}),
        ...(taken ? { taken } : {}) };
    } catch (error) {
      return { kind: "failed", database, error, creation, ...(claimed ? { claimed } : {}), ...(taken ? { taken } : {}) };
    }
  })();
  return {
    finish: async (chapter, read = project, shown, leaves = false) => {
      const opened = await finishEditorWorkspace(started, { leaves, baseUrl, project: read, chapter, profile, fetchImpl,
        cryptoImpl, shown, readTree });
      const { claimed } = await started;
      // A failed request or write changes nothing of the stored Session, and the next load tries again.
      if (claimed === undefined || opened.editor.kind === "editor-ready" || !endRepeats(opened.editor.error)) return opened;
      // The claimed Session of the version 5 rows cannot open. Its text goes to local recovery, and the tab opens a
      // new Session.
      try {
        const database = await openJournalDatabase(indexedDBImpl, scope, cryptoImpl,
          profile.max_json_string_utf8_bytes);
        try {
          await releaseVersion5Session(database, claimed, cryptoImpl, profile.max_json_string_utf8_bytes);
        } finally {
          database.close();
        }
      } catch {
        return opened;
      }
      // The tab stops the use of a stored Session that did not open, so the next open creates a Session.
      globalThis.sessionStorage?.removeItem(activeSessionKey(scope));
      return startEditorWorkspace({ ...options, takeOver: false }).finish(chapter, read, shown);
    },
    otherChapter: async (currentChapterId, shown, keep = false) => {
      const start = await started;
      if (start.kind !== "started" || !start.active) return undefined;
      try {
        const server = (start.sessionValue as GetEditorSessionResponse).base_snapshot;
        // A command of this Editor Session that set another Chapter current moved its Server base there.
        if (server.chapter_id === currentChapterId) return undefined;
        const stored = await storedWorkspace(start.database, start.sessionValue, scope, profile, cryptoImpl);
        const base = stored.session.base_snapshot;
        if (keep) return { chapterId: base.chapter_id, editorSessionId: start.active };
        // A tab with no text to send opens the Current Chapter that the other tab set.
        const back = { chapterId: base.chapter_id, editorSessionId: start.active };
        const text = await earlierBaseText(stored, base.chapter_id, shown);
        if (text !== undefined && !paragraphsEqual(text.shown, text.base)) return back;
        if (text !== undefined) return text.unsent ? { ...back, leavesLater: true,
          revisionId: base.materialized_revision.revision_id } : undefined;
        // The text of a group that needs a reconfirmation goes back to its Chapter, with its recovery state. While
        // the result of a group is not known, the Session sends no command, so the tab opens that Chapter with no Set
        // Current Chapter (#1972). Other open work keeps the Chapter that the other tab set.
        const result = await lostGroupResult(stored);
        if (await hasStoredDecision(stored)) return { ...back, withoutCommand: true, atDecision: true };
        return result === "unknown" ? { ...back, withoutCommand: true }
          : result === "not_applied" ? { ...back, revisionId: server.materialized_revision.revision_id } : undefined;
      } catch (error) {
        // A taken Session that cannot tell its Chapter ends the take-over (ADR 0122).
        if (start.taken !== undefined) throw error;
        // An unreadable Journal keeps the stored Session, so its recovery runs.
        return undefined;
      }
    },
    abandon: () => started.then((start) => {
      start.database?.close();
      if (start.taken !== undefined) releaseEditorSession(start.taken.editor_session_id);
    }),
    taken: () => started.then((start) => start.taken),
    leave: async (error) => {
      const start = await started;
      start.database?.close();
      if (start.taken !== undefined) {
        const max = profile.max_json_string_utf8_bytes;
        await endTakeOver(() => openJournalDatabase(indexedDBImpl, scope, cryptoImpl, max), start.taken, error,
          cryptoImpl, max);
        globalThis.sessionStorage?.removeItem(activeSessionKey(scope));
      }
      const creation = start.creation?.sent !== true ? start.creation : undefined;
      return startEditorWorkspace({ ...options, takeOver: false, creation });
    },
  };
}

/**
 * Puts the text of this tab and of each closed tab of a Project with no Chapter into local recovery: no open shows it in
 * an editor. `editor` and `shown` are of the page of a reopen. When a Chapter comes back, the stored Session of the tab
 * opens with its open work and takes it out of the list (`takeStoredSession`).
 */
export async function keepTextsWithNoChapter({ baseUrl, fetchImpl, project, profile, indexedDBImpl, cryptoImpl, tree,
  editor, shown }: {
  baseUrl: string; fetchImpl: typeof fetch; project: GetProjectResponse; profile: Release1ProtocolProfile;
  indexedDBImpl: IDBFactory; cryptoImpl: Crypto;
  tree: GetManuscriptTreeResponse; editor?: EditorState | undefined; shown?: ShownText | undefined;
}): Promise<void> {
  const scope = project.project_scope;
  const max = profile.max_json_string_utf8_bytes;
  const database = await openJournalDatabase(indexedDBImpl, scope, cryptoImpl, max);
  const own = globalThis.sessionStorage?.getItem(activeSessionKey(scope));
  let locked = false;
  try {
    // A load has no editor, so it reads the stored Session. When that fails, or when another page has the Session open, the
    // scan takes the text with no proof. The lock ends here, so the next open is a load of the Session.
    const live = editor?.kind === "editor-ready" ? editor : undefined;
    locked = !live && !!own && !holdsEditorSessionLock(own) && await lockStoredEditorSession(own).catch(() => false);
    const workspace = live ? { ...live, database }
      : own && (locked || holdsEditorSessionLock(own))
        ? await storedLostWork(database, own, scope, profile, { baseUrl, fetchImpl, cryptoImpl }).catch(() => undefined)
        : undefined;
    if (workspace !== undefined) {
      await closeRemovedChapterWork(workspace, { readTree: async () => tree, own: { shown },
        closeKeys: closeKeysOf(workspace, { baseUrl, fetchImpl, cryptoImpl }) }).catch(() => false);
    }
    await scanClosedTabs(database, cryptoImpl, max, { choose: false, revisions: clientRevisions(profile), own });
  } finally {
    if (locked) releaseEditorSession(own!);
    database.close();
  }
}

/** Opens the editor on `chapter`, the Current Chapter of the Server. A take-over that does not open opens it again. */
export async function openEditorWorkspace(options: EditorWorkspaceOptions & {
  chapter: GetChapterResponse;
}): Promise<EditorState> {
  const opening = startEditorWorkspace({ takeOver: true, ...options });
  const { editor } = await opening.finish(options.chapter);
  if (editor.kind === "editor-ready" || await opening.taken() === undefined) return editor;
  return (await (await opening.leave(editor.error)).finish(options.chapter)).editor;
}

/**
 * The open of the Project after an applied Acceptance whose response has the Editor Session state of the editor of
 * `state`, with no read of the Editor Session (ADR 0106). The open writes the new base as the active base of the Journal of the
 * editor and keeps that Journal. It gives `undefined` when the response does not fit the editor: another Project, another
 * Current Chapter, another Editor Session, the Snapshot identity of the earlier base, a base that is not on the Revision of the
 * response, or a Journal whose active base is not the base of the editor. The page then opens the Project again, as after a response with no state.
 * The response has the Project title and no Project revision, so the open takes no Project field from it: the owner of
 * the Project fields of the page takes a rename of another tab from the read after its Activity event.
 */
export async function acceptedProjectState(state: ProjectReadyState, accepted: AcceptProposalResponse)
  : Promise<ProjectReadyState | undefined> {
  const { editor, profile } = state;
  const served = accepted.editor_session_state ?? undefined;
  const { effect } = accepted;
  const open = accepted.project.open;
  if (editor.kind !== "editor-ready" || served === undefined || effect.kind !== "applied"
    || accepted.project.project_id !== state.project.project.project_id
    || open.kind !== "current_chapter" || open.current_chapter_id !== state.chapter.chapter.chapter_id
    || JSON.stringify(served.editor_session) !== JSON.stringify(editor.session.editor_session)
    // A new base has a new Snapshot identity.
    || served.base_snapshot.snapshot_id === editor.session.base_snapshot.snapshot_id) {
    return undefined;
  }
  const chapter: GetChapterResponse = { ...state.chapter, project_activity_position: effect.project_activity_position,
    chapter: { ...state.chapter.chapter, current_revision: effect.authoritative_revision } };
  try {
    // The open has the checks of a read of the Editor Session: among them, the base is the Revision of the response.
    const session = await validateSession(sessionWithState(editor.session, served), state.project.project_scope,
      chapter, profile, editor.cryptoImpl);
    const workspace: EditorWorkspace = { database: editor.database, partition: editor.partition, session,
      cryptoImpl: editor.cryptoImpl, maxJsonStringUtf8Bytes: editor.maxJsonStringUtf8Bytes,
      ...(editor.listedChapters === undefined ? {} : { listedChapters: editor.listedChapters }) };
    // The Acceptance starts only with saved input, and the editor takes no input while it runs. The write compares
    // the active base of the Journal in its transaction, so a later base of the Journal stays.
    const transaction = workspace.database.transaction("metadata", "readwrite");
    const key = `active_base:${workspace.partition.journal_partition_id}`;
    const stored = await requestResult(transaction.objectStore("metadata").get(key)) as
      { value?: { snapshot_id?: unknown } } | undefined;
    if (stored?.value?.snapshot_id !== editor.session.base_snapshot.snapshot_id) {
      transaction.abort();
      return undefined;
    }
    transaction.objectStore("metadata").put({ key, value: session.base_snapshot });
    await transactionResult(transaction);
    const { reads: _earlierReads, ...rest } = state;
    return { ...rest, chapter,
      editor: { kind: "editor-ready", ...workspace, openedProjection: await rebuildPendingProjection(workspace) } };
  } catch {
    return undefined;
  }
}

/** Tells if the stored Editor Session has a base that is not the text of the Chapter read. */
function baseIsNotChapter(value: unknown, chapter: GetChapterResponse): boolean {
  const base = (value as { base_snapshot?: { chapter_id?: unknown; materialized_revision?: { revision_id?: unknown } } }
    | undefined)?.base_snapshot;
  return base?.chapter_id !== chapter.chapter.chapter_id
    || base?.materialized_revision?.revision_id !== chapter.chapter.current_revision.revision_id;
}

/**
 * The Chapter read with the base of a new Editor Session of the same Chapter, when that base is later than the read.
 * Another tab can save between the Chapter read and the creation.
 */
function chapterAtLaterBase(chapter: GetChapterResponse, value: unknown): GetChapterResponse {
  const base = (value as Partial<GetEditorSessionResponse> | undefined)?.base_snapshot;
  if (base?.chapter_id !== chapter.chapter.chapter_id || base.materialized_revision === undefined
    || !boundedU64(base.project_activity_position) || !boundedU64(chapter.project_activity_position)
    || BigInt(base.project_activity_position) <= BigInt(chapter.project_activity_position)) return chapter;
  return { ...chapter, project_activity_position: base.project_activity_position,
    chapter: { ...chapter.chapter, current_revision: base.materialized_revision } };
}

/** The Chapter at the Server base of the Editor Session `value`, when that base is an earlier Revision of `chapter`. */
function chapterAtSessionBase(chapter: GetChapterResponse, value: unknown): GetChapterResponse {
  const base = (value as Partial<GetEditorSessionResponse> | undefined)?.base_snapshot;
  if (base?.chapter_id !== chapter.chapter.chapter_id || base.materialized_revision === undefined
    || !boundedU64(base.project_activity_position) || !boundedU64(chapter.project_activity_position)
    || BigInt(base.project_activity_position) >= BigInt(chapter.project_activity_position)) return chapter;
  return { ...chapter, project_activity_position: base.project_activity_position,
    chapter: { ...chapter.chapter, current_revision: base.materialized_revision } };
}

/** The workspace of the stored Editor Session. A deletion moves its Server base (ADR 0107), so it has the Journal base. */
async function storedWorkspace(database: IDBDatabase, value: unknown, scope: ProjectScope,
  profile: Release1ProtocolProfile, cryptoImpl: Crypto): Promise<EditorWorkspace>;
async function storedWorkspace(database: IDBDatabase, value: unknown, scope: ProjectScope,
  profile: Release1ProtocolProfile, cryptoImpl: Crypto, withGroups: true):
  Promise<EditorWorkspace & { groups: JournalSubmissionGroup[] }>;
/**
 * `withGroups` also reads the submission groups of the partition, in the same transaction, for the check of an open
 * candidate (ADR 0135). That check then reads the whole Journal only for a partition with such a group.
 */
async function storedWorkspace(database: IDBDatabase, value: unknown, scope: ProjectScope,
  profile: Release1ProtocolProfile, cryptoImpl: Crypto, withGroups = false):
  Promise<EditorWorkspace & { groups?: JournalSubmissionGroup[] }> {
  const served = value as GetEditorSessionResponse;
  const partition = partitionFrom(served, scope, profile);
  const transaction = database.transaction(withGroups ? ["metadata", "submission_groups"] : "metadata", "readonly");
  const [storedValue, groups] = await Promise.all([requestResult(transaction.objectStore("metadata")
    .get(`active_base:${partition.journal_partition_id}`)), withGroups
    ? requestResult(transaction.objectStore("submission_groups").index("working_partition")
      .getAll(partition.journal_partition_id)) as Promise<JournalSubmissionGroup[]>
    : undefined]);
  const stored = (storedValue as { value?: GetEditorSessionResponse["base_snapshot"] } | undefined)?.value;
  // The Journal then has the earlier base, which the check of its rows uses. Another earlier base is corrupt, and the
  // check counts it as open work.
  const moved = stored !== undefined && boundedU64(stored.project_activity_position)
    && boundedU64(served.base_snapshot.project_activity_position)
    && BigInt(stored.project_activity_position) < BigInt(served.base_snapshot.project_activity_position);
  const session = moved ? { ...served, base_snapshot: stored } : served;
  return { database, partition, session, cryptoImpl, maxJsonStringUtf8Bytes: profile.max_json_string_utf8_bytes,
    ...groups === undefined ? {} : { groups } };
}

/** The open work of a stored Editor Session that an open leaves. */
interface LeavingText extends EarlierBaseText {
  readonly kept: readonly (OpenProposalText | EarlierJournalText)[];
  /** The rows in place of `kept` when no text of the Chapter goes again: one row has the whole text of the Chapter. */
  readonly whole: LeavingText["kept"];
  /** `kept` has input in a candidate, and the Session can still save all of it at its base. */
  readonly unsent: boolean;
}

/**
 * The open work of the stored Editor Session, for an open that leaves that Session: the text that a catch-up can put on the
 * current Chapter (ADR 0107), and in `kept` each text that the client does not send again. That is text of the Chapter that
 * the Server refused, input in a candidate (ADR 0158), and the runs that an open candidate stopped (ADR 0135). It is
 * `undefined` when the work waits: a save that went out with no known result or with a reconfirmation, and a decision. A
 * group that never went to the Server, or that has no Admission, did not apply, so its text can catch up (#1964). `shown` is
 * the text that a live tab shows, with the input that is only in memory. Each part of the text goes to one place: into the text that goes again, or into one row.
 */
async function earlierBaseText(workspace: EditorWorkspace, chapterId: string,
  shown: ShownText | undefined): Promise<LeavingText | undefined> {
  const { partition, session: { base_snapshot: base } } = workspace;
  if (base.chapter_id !== chapterId || await hasStoredDecision(workspace)) return undefined;
  const snapshot = await validateJournalSnapshot(workspace, await readJournalSnapshot(workspace));
  const conflicts = candidateConflicts(snapshot, base.chapter_id);
  // The work that the author retained for manual re-entry, or that the removal of its Chapter closed, is not open.
  const retained = retainedRecoverySequences(snapshot);
  const closed = (group: JournalSubmissionGroup) => group.ordered_coverage.every(({ local_intent_sequence: sequence }) =>
    retained.has(sequence) || closedByRemoval(snapshot, group.frozen_request_body.chapter_id, sequence));
  let refused = false;
  let unsent = shown === undefined || shown.candidates.size === 0;
  for (const group of snapshot.groups) {
    const { settlement, frozen_request_body: request } = group;
    if (closed(group) || await groupNeverSent(workspace, group)) continue;
    if (settlement.kind === "unsettled" || settlement.kind === "outcome_query_requires_reconfirmation") return undefined;
    if (!notApplied(group)) continue;
    const stale = settlement.kind === "zero_authority_receipt_settled" && settlement.effect.kind === "conflicted"
      && settlement.effect.reason === "stale_authoritative_head";
    if (request.proposal_target != null) unsent = false;
    else if (stale || conflicts.includes(group)) continue;
    // The pending text is of the Chapter of the Session.
    else if (request.chapter_id !== chapterId) return undefined;
    else if (settlement.kind === "zero_authority_receipt_settled") refused = true;
  }
  const candidates = openCandidateTexts(workspace, snapshot, shown?.candidates);
  const blocks = base.materialized_revision.blocks;
  const text = { base: blocks, shown: shown?.blocks ?? (await rebuildPendingProjection(workspace, snapshot)).blocks };
  const whole = [...candidates, ...paragraphsEqual(text.shown, blocks) ? []
    : [unsavedText(partition, flattenChapterBody(text.shown))]];
  const leaving = { ...text, whole, kept: candidates, unsent: unsent && candidates.length > 0 };
  if (!refused && conflicts.length === 0) return leaving;
  const named = refused ? undefined : namedBlockIds(conflicts);
  if (named === undefined) return withWholeRow(leaving);
  const { text: rest, runs } = keepCandidateText(text, named);
  return { ...leaving, ...rest, kept: [...candidates, ...runs.map((run): OpenProposalText => ({ format_version: 1,
    disposition: "retained_from_open_proposal", project_scope: partition.project_scope,
    journal_partition_id: partition.journal_partition_id,
    journal_submission_group_id: conflicts[0]!.journal_submission_group_id, ...run }))] };
}

/** `text` with no text of the Chapter that goes again (ADR 0158). */
const withWholeRow = (text: LeavingText): LeavingText => ({ ...text, shown: text.base, kept: text.whole });

/** Sends the outcome Query of each Author Edit group of the stored Editor Session that went out with no known result. */
async function settleLostGroups(workspace: EditorWorkspace | undefined, options: OutcomeOptions): Promise<void> {
  if (workspace === undefined) return;
  const snapshot = await validateJournalSnapshot(workspace, await readJournalSnapshot(workspace));
  await queryLostGroups(workspace, snapshot.groups, options);
}

type OutcomeOptions = { baseUrl: string; fetchImpl: typeof fetch; cryptoImpl: Crypto; close?: true };

/** Queries each unsettled group of `groups`. All requests stop after `LOAD_OUTCOME_WAIT_MS`. A failure leaves its group as it is. */
async function queryLostGroups(workspace: EditorWorkspace, groups: readonly JournalSubmissionGroup[],
  options: OutcomeOptions): Promise<void> {
  const wait = new AbortController();
  const timer = setTimeout(() => wait.abort(new Error("The outcome Query of the load did not answer")), LOAD_OUTCOME_WAIT_MS);
  const fetchImpl = stoppedFetch(options.fetchImpl, wait.signal);
  for (const group of groups) {
    if (group.settlement.kind !== "unsettled") continue;
    await queryLostOutcome({ ...options, workspace, group, fetchImpl }).catch(() => undefined);
  }
  clearTimeout(timer);
}

/** Closes the keys of the groups that went out, before their text goes to a row of their deleted Chapter (ADR 0160). */
const closeKeysOf = (workspace: EditorWorkspace, options: OutcomeOptions) => (groups: JournalSubmissionGroup[]) =>
  queryLostGroups(workspace, groups, { ...options, close: true });

/** The stored Editor Session `id` when its Journal has a group with no result. */
async function storedLostWork(database: IDBDatabase, id: string, scope: ProjectScope, profile: Release1ProtocolProfile, {
  baseUrl, fetchImpl, cryptoImpl }: OutcomeOptions): Promise<EditorWorkspace | undefined> {
  const transaction = database.transaction(["partitions", "submission_groups"], "readonly");
  // A Session has one partition for each set of client revisions that wrote with it.
  const partitions = (await requestResult(transaction.objectStore("partitions").getAll()) as JournalPartition[])
    .filter((row) => row.editor_session_id === id);
  const groups = await Promise.all(partitions.map((row) => requestResult(transaction.objectStore("submission_groups")
    .index("working_partition").getAll(row.journal_partition_id)) as Promise<JournalSubmissionGroup[]>));
  if (!groups.flat().some((group) => group.settlement.kind === "unsettled")) return undefined;
  const value = await getEditorSession({ baseUrl, projectId: scope.project_id, editorSessionId: id, fetchImpl });
  return storedWorkspace(database, value, scope, profile, cryptoImpl);
}

/**
 * The result of the Author Edit groups of the stored Editor Session that keeps its Chapter: "unknown" for a group that
 * went out with no known result, "not_applied" for a group with a reconfirmation, else `undefined`.
 */
async function lostGroupResult(workspace: EditorWorkspace): Promise<"unknown" | "not_applied" | undefined> {
  const snapshot = await validateJournalSnapshot(workspace, await readJournalSnapshot(workspace));
  let result: "not_applied" | undefined;
  for (const group of snapshot.groups) {
    const kind = group.settlement.kind;
    if (kind === "unsettled" && !await groupNeverSent(workspace, group)) return "unknown";
    if (kind === "outcome_query_requires_reconfirmation") result = "not_applied";
  }
  return result;
}

/**
 * True when the Journal of the Editor Session has a decision with no known result, also a Withdrawal: only its retry
 * settles it (#2562).
 */
export const hasStoredDecision = (workspace: EditorWorkspace): Promise<boolean> =>
  partitionHasOpenDecision(workspace.database, workspace.partition.journal_partition_id);

async function finishEditorWorkspace(started: Promise<EditorSessionStart>, {
  baseUrl, project, chapter, profile, fetchImpl, cryptoImpl, shown, leaves, readTree,
}: {
  leaves: boolean;
  baseUrl: string;
  project: GetProjectResponse;
  chapter: GetChapterResponse;
  profile: Release1ProtocolProfile;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  shown?: ShownText | undefined;
  readTree: () => Promise<GetManuscriptTreeResponse>;
}): Promise<OpenedEditorWorkspace> {
  const scope = project.project_scope;
  let start = await started;
  // The text of the stored Session that the new Editor Session puts on the current Chapter (ADR 0107).
  let text: LeavingText | undefined;
  // The text that the copy to the new Editor Session does not send (ADR 0135, ADR 0158).
  let kept: LeavingText["kept"] = [];
  // `text` or `kept` has the text of `shown`.
  let usesShown = false;
  let atDecision = false;
  const mintId = () => uuidV7(cryptoImpl);
  // ADR 0107: another Editor Session can write, so the stored Session can have an earlier base than the Chapter read.
  // When its Journal partition has no open work, the load opens a new Editor Session, as a new tab does. When its open
  // work is Author Edit text that has an Author Edit form on the Chapter, the new Editor Session gets that text. A
  // Set Current Chapter of a catch-up that stopped before the copy moved the Server base to the current Revision of
  // the same Chapter, and the records still bind the earlier base (#1953). When the text of those records can catch
  // up, the check uses the base of the Journal. Else a command of this Session moved its base, as a Chapter switch or
  // an Author Edit with a lost response does, and the check uses the Server base (ADR 0105).
  const stored = start.kind === "started" && start.active
    ? await storedWorkspace(start.database, start.sessionValue, scope, profile, cryptoImpl, true)
      .catch(() => undefined)
    : undefined;
  const server = start.kind === "started" ? (start.sessionValue as GetEditorSessionResponse | null)?.base_snapshot
    : undefined;
  const journal = stored?.session.base_snapshot;
  const journalBound = stored !== undefined && journal!.snapshot_id !== server?.snapshot_id
    && journal!.chapter_id === server?.chapter_id && await journalHasOpenWork(stored).catch(() => false)
    && await earlierBaseText(stored, journal!.chapter_id, shown).catch(() => undefined) !== undefined;
  // A save that the Server did not take starts it also at the same Revision (ADR 0135, ADR 0158).
  if (start.kind === "started" && start.active
    && (baseIsNotChapter(journalBound ? stored!.session : start.sessionValue, chapter)
      || stored?.groups.some(notApplied) === true && await readJournalSnapshot(stored).then((snapshot) =>
        hasStoppedSave(snapshot, journal!.chapter_id), () => false))) {
    if (journalBound) start = { ...start, sessionValue: stored!.session };
    try {
      if (stored === undefined) throw new Error("The Journal of the stored Editor Session is not readable");
      // A kept row alone does not keep the Session: the list shows it with each Session.
      if (!await journalHasOpenWork(stored) && !await hasStoredDecision(stored)) {
        start = { ...start, active: null };
      } else {
        text = await earlierBaseText(stored, chapter.chapter.chapter_id, shown);
        if (text !== undefined) {
          start = { ...start, active: null };
          usesShown = true;
          kept = text.kept;
        } else if (stored.session.base_snapshot.chapter_id === chapter.chapter.chapter_id
          && ((atDecision = await hasStoredDecision(stored)) || await lostGroupResult(stored) !== undefined)) {
          // Another tab wrote a later Revision of the Chapter of a group with no known result or with a reconfirmation. The tab
          // opens the Chapter at the base of its Session and shows the text of the group there, as a tab that stayed
          // open does (ADR 0107). The group stays in its recovery, and no command moves the base (#1972). A decision
          // with no known result opens the Chapter there too, and its retry shows (#2562).
          chapter = chapterAtSessionBase(chapter, start.sessionValue);
        } else if (stored.session.base_snapshot.chapter_id !== chapter.chapter.chapter_id) {
          // Another tab set another Chapter current, and the text of this tab has no change to send, so `otherChapter`
          // opened that Chapter. Nothing is lost, and the open shows it in a new Editor Session. Input in a candidate that
          // the Session can still save stays in it when the request for its Chapter failed: the next load sends it again.
          const own = await earlierBaseText(stored, stored.session.base_snapshot.chapter_id, shown);
          if (own !== undefined && paragraphsEqual(own.shown, own.base) && (leaves || !own.unsent)) {
            start = { ...start, active: null };
            usesShown = true;
            kept = own.kept;
          }
        }
      }
    } catch {
      // An unreadable Journal keeps the stored Session, so its recovery runs.
      text = undefined;
    }
  }
  // The stored Session has work of another Chapter than the one that opens, so a step failed: the check of a deleted
  // Chapter, or the request for its own Chapter. The base of this Chapter must not replace the base of that work.
  if (start.kind === "started" && start.active && stored !== undefined && journal!.chapter_id !== chapter.chapter.chapter_id) {
    const error = await Promise.all([journalHasOpenWork(stored), hasStoredDecision(stored)]).then((works) =>
      works.includes(true) ? new DOMException("The Chapter of the stored work did not open", "AbortError") : undefined,
    (failure: unknown) => failure);
    if (error !== undefined) start = { kind: "failed", database: start.database, error };
  }
  if (start.kind === "started" && !start.active) {
    try {
      const options = { baseUrl, project, profile, fetchImpl, cryptoImpl };
      start = { ...start, sessionValue: await createSession(start.creation ?? prepareSessionCreation(options),
        options) };
      // A save of another tab between the Chapter read and the creation gives the new Editor Session a later base.
      chapter = chapterAtLaterBase(chapter, start.sessionValue);
    } catch (error) {
      start = { kind: "failed", database: start.database, error };
    }
  }
  if (start.kind === "failed") {
    start.database?.close();
    // The Journal did not open, for example a Journal of an earlier version (ADR 0099), or the Session request failed.
    return { editor: { kind: "editor-read-only-recovery", code: "local_journal_unavailable", error: start.error },
      chapter };
  }
  const { database, sessionValue } = start;
  // A new Session whose lock this open took, so that a failed open ends it.
  let created: string | undefined;
  try {
    const sessionKey = activeSessionKey(scope);
    const session = await validateSession(sessionValue, scope, chapter, profile, cryptoImpl);
    const partition = partitionFrom(session, scope, profile);
    const workspace: EditorWorkspace = { database, partition, session, cryptoImpl,
      maxJsonStringUtf8Bytes: profile.max_json_string_utf8_bytes };
    const sessionId = session.editor_session.editor_session_id;
    // The new Session replaces the stored Session and gets its text.
    const replaced = stored !== undefined && stored.partition.editor_session_id !== sessionId;
    // The lock comes before the partition row, so a scan of another tab never examines the partition of an open tab.
    const took = !holdsEditorSessionLock(sessionId);
    if (!await lockEditorSession(sessionId)) throw new Error("Another page writes with the Editor Session");
    if (took) created = sessionId;
    const transaction = database.transaction(["metadata", "partitions"], "readwrite");
    const partitions = transaction.objectStore("partitions");
    const metadata = transaction.objectStore("metadata");
    const activeBaseKey = `active_base:${partition.journal_partition_id}`;
    const [existingPartition, activeBase] = await Promise.all([
      requestResult(partitions.get(partition.journal_partition_id)),
      requestResult(metadata.get(activeBaseKey)),
    ]);
    if (existingPartition && JSON.stringify(existingPartition) !== JSON.stringify(partition)) {
      transaction.abort();
      throw new Error("Local Edit Journal partition is corrupt");
    }
    const storedBase = (activeBase as { value?: GetEditorSessionResponse["base_snapshot"] } | undefined)
      ?.value;
    const storedMatchesSession = activeBase !== undefined
      && JSON.stringify(storedBase) === JSON.stringify(session.base_snapshot);
    // The Session may install a later authorized base in this Journal partition. An admitted current-Chapter
    // transition changes the snapshot identity and advances project_activity_position.
    const successorAuthorizedBase = storedBase !== undefined
      && UUID.test(storedBase.snapshot_id)
      && UUID.test(storedBase.chapter_id)
      && boundedU64(storedBase.project_activity_position)
      && storedBase.snapshot_id !== session.base_snapshot.snapshot_id
      && BigInt(storedBase.project_activity_position)
        < BigInt(session.base_snapshot.project_activity_position);
    if (activeBase && !storedMatchesSession && !successorAuthorizedBase) {
      transaction.abort();
      throw new Error("Local Edit Journal active base is corrupt");
    }
    if (!existingPartition) partitions.add(partition);
    // The mark that a partition opened with this client, so a later take-over can tell it from rows of an earlier client.
    metadata.put({ key: partitionSeenKey(partition.journal_partition_id), value: true });
    // Until the copy ends, no scan examines the new partition, and a stop keeps the stored Session (ADR 0122).
    if (replaced) {
      metadata.put({ key: partitionMarkKey(partition.journal_partition_id), value: { by: "copying" } satisfies PartitionMark });
    }
    if (!activeBase) {
      metadata.add({ key: activeBaseKey, value: session.base_snapshot });
    } else if (!storedMatchesSession) {
      metadata.put({ key: activeBaseKey, value: session.base_snapshot });
    }
    await transactionResult(transaction);
    // The tab changes to the new Session only after its Journal has the text, so a stop keeps the stored Session.
    const current = session.base_snapshot.materialized_revision.blocks;
    // The one measure of the catch-up (ADR 0136): its steps go as one Author Edit, and the Chapter after each step passes
    // the limit of the store. A Session of a Chapter names no head of an open Proposal.
    const steps = text === undefined ? [] : stepsOnCurrent(current, blocksOnCurrent(text, current, mintId));
    const fits = steps !== undefined && catchUpLimit(0, current, steps) === undefined;
    const catchUp = fits ? steps : [];
    if (!fits) kept = text!.whole;
    const undoGroupId = uuidV7(cryptoImpl);
    const createdAt = new Date().toISOString();
    for (const edit of catchUp) {
      await appendAuthorEdit(workspace, { ...edit, inputOrigin: "selection_replacement", undoGroupId, createdAt },
        cryptoImpl);
    }
    // For a Session of version 5 rows, the record comes while this tab has the lock of the stored Session, so no other
    // tab copies the same text again (#1965).
    if (replaced) {
      const to = { editor_session_id: sessionId, journal_partition_id: partition.journal_partition_id };
      await endSessionCopy(database, stored!.partition.journal_partition_id, to, kept);
      if (usesShown) shown?.onPlaced?.();
      await recordSessionTransfer(database, stored!.partition.editor_session_id, to);
    }
    if (!isProjectDeleted(scope.project_id)) {
      globalThis.sessionStorage?.setItem(sessionKey, session.editor_session.editor_session_id);
    }
    releaseEarlierEditorSessions(session.editor_session.editor_session_id);
    const snapshot = await validateJournalSnapshot(workspace, await readJournalSnapshot(workspace));
    // Without the tree, the work of a removed Chapter stays open until the next open.
    const closed = await closeRemovedChapterWork(workspace, { read: snapshot, readTree }).catch(() => false);
    const pending = await rebuildPendingProjection(workspace, closed ? undefined : snapshot);
    return { editor: { kind: "editor-ready", ...workspace, openedProjection: pending }, chapter,
      ...(atDecision ? { atDecision } : {}) };
  } catch (error) {
    if (created !== undefined) releaseEditorSession(created);
    database.close();
    return { editor: { kind: "editor-read-only-recovery", code: "local_journal_unavailable", error }, chapter };
  }
}
