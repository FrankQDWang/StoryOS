import { afterEach, expect, it, vi } from "vitest";
import { digestApplyAuthorEdit } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { GetChapterResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  clientRevisions, scanClosedTabs, retainTakenWork, takeStoredSession,
} from "../../src/closed-tab-work.ts";
import { openEditorWorkspace, startEditorWorkspace } from "../../src/editor-session.ts";
import { releaseEditorSession } from "../../src/editor-session-lock.ts";
import { submitOnePendingAuthorEdit } from "../../src/author-edit-submission.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { appendAuthorEdit } from "../../src/local-edit-journal.ts";
import { captureManuscriptChange } from "../../src/manuscript-doc.ts";
import { readLocalRecovery } from "../../src/local-edit-recovery.ts";
import {
  partitionMarkKey, partitionSeenKey, removedChapterKey, type RemovedChapterText,
} from "../../src/local-recovery-record.ts";
import { decide } from "./journal-decision-fixture.ts";
import { FIRST_APPEND_EDIT, SECOND_APPEND_EDIT } from "./local-edit-journal-append-fixture.ts";
import { holdInOtherPage } from "./other-page-lock.ts";
import {
  BLOCK, OWNER, PROJECT, SESSION, closeTrackedDatabases, createAppliedAuthorEditResponse, createBrowserScenario,
  deleteJournal, jsonResponse, requestHeaders, requestResult, requireEditorReady, requireRequestBody, trackDatabase,
} from "./scenario.ts";

// Issue 2261: a tab closes with open work in the Local Edit Journal, and a new tab opens the Project.
const ACTIVE_KEY = `active_session:${OWNER}:${PROJECT}`;
const P = `/api/v1/projects/${PROJECT}`;
const SESSION_READ = `GET ${P}/editor-sessions/${SESSION}`;
const SESSION_CREATE = `POST ${P}/editor-sessions`;
const CHALLENGE = `POST ${P}/anti-forgery-challenges`;
const AUTHOR_EDIT = `POST ${P}/manuscript/author-edits`;
const LATER_REVISION = "018f0000-0000-7001-8000-0000000000f3";
const LATER_BLOCK = "018f0000-0000-7001-8000-0000000000f4";
const PROPOSAL = "018f0000-0000-7001-8000-0000000000f6";
/** The Editor Session and the base snapshot of the creation `index` of the fake Server, from 1. */
const createdSession = (index: number) => `018f0000-0000-7001-8000-0000000001${index.toString(16).padStart(2, "0")}`;
const createdSnapshot = (index: number) => `018f0000-0000-7001-8000-0000000002${index.toString(16).padStart(2, "0")}`;
const NEW_SESSION = createdSession(1);
const sessionRead = (editorSessionId: string) => `GET ${P}/editor-sessions/${editorSessionId}`;
/** The options of a direct scan that takes over no partition. */
const retainOnly = { choose: false, revisions: clientRevisions(createBrowserScenario().profile) };
let creations = 0;
// The answer of each creation, which a later read of that Session gives.
const createdAnswers = new Map<string, unknown>();

const databases = new Set<IDBDatabase>();
const scenario = createBrowserScenario();
const binding = scenario.session.editor_session;
/** The Journal partition id of the Editor Session `sessionId` of this browser (`partitionFrom`). */
const partitionOf = (sessionId: string) => [OWNER, PROJECT, sessionId, binding.client_session_binding_ref,
  binding.client_session_generation, binding.client_contract_revision, binding.security_policy_revision,
  scenario.profile.limit_profile_revision].join(":");
const CLOSED = partitionOf(SESSION);

// The requests that a fake Server of a test did not serve. Each test ends with none.
const unexpected: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  const served = unexpected.splice(0);
  closeTrackedDatabases(databases);
  sessionStorage.removeItem(ACTIVE_KEY);
  releaseEditorSession(SESSION);
  for (let index = 1; index <= creations; index += 1) releaseEditorSession(createdSession(index));
  creations = 0;
  createdAnswers.clear();
  await deleteJournal(scenario.journalName);
  expect(served).toEqual([]);
});

/** The Chapter after a save of another tab: a later Revision with a second block. */
const LATER_CHAPTER: GetChapterResponse = { ...scenario.chapter, project_activity_position: "1",
  chapter: { ...scenario.chapter.chapter, current_revision: { revision_id: LATER_REVISION, body: "Base\nLater",
    blocks: [{ manuscript_block_id: BLOCK, block_kind: "paragraph", text: "Base" },
      { manuscript_block_id: LATER_BLOCK, block_kind: "paragraph", text: "Later" }] } } };

/** The Chapter after a second save of another tab: a later Revision with a third block. */
const LAST_CHAPTER: GetChapterResponse = { ...LATER_CHAPTER, project_activity_position: "2",
  chapter: { ...LATER_CHAPTER.chapter, current_revision: { revision_id: "018f0000-0000-7001-8000-0000000000f7",
    body: "Base\nLater\nLast", blocks: [...LATER_CHAPTER.chapter.current_revision.blocks,
      { manuscript_block_id: "018f0000-0000-7001-8000-0000000000f8", block_kind: "paragraph", text: "Last" }] } } };

async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * A fake Server that serves only the `allowed` requests of a test and records each request. A request that is not
 * allowed goes to `unexpected`, and it throws; the test compares the list of requests. Each creation gives a new Editor Session and base
 * snapshot, on the Revision of `later` when the test gives it. An Author Edit gets `answer`, or no answer. The
 * conflict names the later head of another tab, as the Server records it (`author_edit/replay.rs:42-51`).
 */
function fakeServer(allowed: readonly string[], { answer, later, read, create }: { answer?: "conflicted";
  later?: GetChapterResponse;
  read?: "unavailable" | "refused" | "invalid" | "lost" | "stalled" | "page" | "missing" | "conflict" | "challenge";
  create?: "unavailable" } = {}) {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    requests.push(name);
    if (!allowed.includes(name)) {
      unexpected.push(name);
      throw new Error(`unexpected request: ${name}`);
    }
    if (name === SESSION_READ) {
      if (read === "unavailable") return jsonResponse({ code: "service_unavailable" }, 503);
      // A request that gets no HTTP answer, as when the network fails.
      if (read === "lost") throw new TypeError("Failed to fetch");
      if (read === "stalled") return new Promise<Response>(() => {});
      // An answer with status 200 whose body is not JSON, as from a proxy before the Server.
      if (read === "page") return new Response("<html></html>", { headers: { "content-type": "text/html" } });
      if (read === "missing") return new Response("<html></html>", { status: 404 });
      // Answers that only the gates of a command give (`storyos-server/src/lib.rs`); each is transient here.
      if (read === "conflict") return jsonResponse({ code: "idempotency_binding_conflict" }, 409);
      if (read === "challenge") return jsonResponse({ code: "challenge_invalid" }, 422);
      if (read === "refused") return jsonResponse({ code: "resource_unavailable" }, 404);
      return jsonResponse({ ...scenario.session, schema_id: "storyos.query.editor-session.response.v2",
        ...read === "invalid" ? { project_scope: { ...scenario.project.project_scope, project_id: PROPOSAL } } : {} });
    }
    const createdRead = [...createdAnswers.keys()].find((id) => name === sessionRead(id));
    if (createdRead !== undefined) {
      return jsonResponse({ ...createdAnswers.get(createdRead) as object,
        schema_id: "storyos.query.editor-session.response.v2" });
    }
    if (name === SESSION_CREATE) {
      if (create === "unavailable") return jsonResponse({ code: "service_unavailable" }, 503);
      creations += 1;
      const editor_session = { ...scenario.session.editor_session, editor_session_id: createdSession(creations) };
      const base_snapshot = { ...scenario.session.base_snapshot, snapshot_id: createdSnapshot(creations) };
      const revision = later?.chapter.current_revision;
      const answer = revision === undefined ? { ...scenario.session, editor_session, base_snapshot }
        : { ...scenario.session, editor_session, base_snapshot: { ...base_snapshot,
          project_activity_position: later!.project_activity_position,
          authoritative_head_revision_id: revision.revision_id, materialized_revision: revision,
          materialized_payload_digest: { ...scenario.session.base_snapshot.materialized_payload_digest,
            value_hex_lowercase: await sha256(revision.body) } } };
      createdAnswers.set(editor_session.editor_session_id, answer);
      return jsonResponse(answer);
    }
    if (name === CHALLENGE) {
      return jsonResponse({ nonce: "b".repeat(64), expires_at: new Date(Date.now() + 60_000).toISOString(),
        limit_profile_revision: scenario.profile.limit_profile_revision });
    }
    if (answer === undefined) return new Promise<Response>(() => {});
    const request = requireRequestBody(init);
    const applied = createAppliedAuthorEditResponse({ request, commandDigest: await digestApplyAuthorEdit(request as never),
      idempotencyKey: requestHeaders(init).get("idempotency-key")! });
    const head = LATER_REVISION;
    return jsonResponse({ ...applied, effect: { kind: "conflicted", reason: "stale_authoritative_head",
      current_authoritative_revision_id: head }, receipt: { ...applied.receipt, result: "conflicted",
      prior_heads: [head], resulting_heads: [head], proposal_revision_ids: [], authoritative_revision_ids: [],
      authoritative_commit_ids: [], author_action_sequence: null } });
  };
  return { fetchImpl, requests };
}

/** Opens the editor of the Project. A null `active` is a tab with no Editor Session in its session storage. */
async function open(server: ReturnType<typeof fakeServer>, active: string | null, chapter = scenario.chapter) {
  if (active === null) sessionStorage.removeItem(ACTIVE_KEY);
  else sessionStorage.setItem(ACTIVE_KEY, active);
  const state = await openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
    chapter, profile: scenario.profile, fetchImpl: server.fetchImpl });
  requireEditorReady(state);
  trackDatabase(state.database, databases);
  return state;
}

/** Closes the tab of `state`: its page ends the lock of its Session, and its session storage goes. */
function close(state: EditorReadyState) {
  state.database.close();
  databases.delete(state.database);
  releaseEditorSession(state.session.editor_session.editor_session_id);
  sessionStorage.removeItem(ACTIVE_KEY);
}

type Closed = "nothing" | "records" | "sent" | "frozen" | "conflicted" | "decision" | "first_line";

/**
 * Leaves the partition of `SESSION` as a tab that closed. "records" has the records "Base!" and "Base!?" with no group.
 * "frozen" has a group of "Base!" that went out with no answer and a record "Base!?" that follows it, also when the
 * Server applied it. "sent" has that group with no later record. "conflicted" has a group of "Base!" with that answer.
 * "decision" has only an Acceptance with no answer, and no record. "first_line" has one record that makes the paragraph
 * flush. It gives the open state of the tab before it closed.
 */
async function closedTab(kind: Closed) {
  await deleteJournal(scenario.journalName);
  const server = fakeServer([SESSION_READ, CHALLENGE, AUTHOR_EDIT],
    kind === "conflicted" ? { answer: kind } : {});
  const state = await open(server, SESSION);
  if (kind === "first_line") {
    const base = [{ manuscript_block_id: BLOCK, block_kind: "paragraph" as const, text: "Base" }];
    await appendAuthorEdit(state, { ...captureManuscriptChange(base, [{ ...base[0]!, first_line: "flush" }])!,
      inputOrigin: "set_first_line", undoGroupId: PROPOSAL, createdAt: "2026-08-15T08:00:00.000Z" });
  } else if (kind !== "nothing" && kind !== "decision") await appendAuthorEdit(state, FIRST_APPEND_EDIT);
  if (kind === "decision") await decide(state, 1, PROPOSAL, "unsettled");
  const submit = () => submitOnePendingAuthorEdit({ workspace: state, baseUrl: location.origin,
    fetchImpl: server.fetchImpl });
  if (kind === "conflicted") await submit();
  if (kind === "frozen" || kind === "sent") {
    void submit().catch(() => undefined);
    await expect.poll(() => server.requests.includes(AUTHOR_EDIT)).toBe(true);
  }
  if (kind === "records" || kind === "frozen") await appendAuthorEdit(state, SECOND_APPEND_EDIT);
  const sent = kind === "conflicted" || kind === "frozen" || kind === "sent";
  expect(server.requests).toEqual(sent ? [SESSION_READ, CHALLENGE, AUTHOR_EDIT] : [SESSION_READ]);
  close(state);
  return state;
}

/** The retained text rows of the Journal, by partition, and the marks of the partitions. */
async function stored() {
  const database = await requestResult(indexedDB.open(scenario.journalName)) as IDBDatabase;
  try {
    const rows = await requestResult(database.transaction("metadata").objectStore("metadata").getAll()) as
      { key: string; value: unknown }[];
    return {
      texts: rows.filter(({ key }) => key.startsWith("local_retained_recovery:")).map(({ value }) => {
        const { journal_partition_id: partition, text } = value as { journal_partition_id: string; text: string };
        return [partition === CLOSED ? "closed" : partition, text];
      }),
      marks: Object.fromEntries(rows.filter(({ key }) => key.startsWith("partition_closed:"))
        .map(({ key, value }) => [key.slice("partition_closed:".length), (value as { by: string }).by])),
      seen: rows.filter(({ key }) => key.startsWith("partition_seen:"))
        .map(({ key }) => key.slice("partition_seen:".length)),
    };
  } finally {
    database.close();
  }
}

/** Opens a new tab with no stored Session, then closes it. It gives the requests and the shown recovery texts. */
async function newTab(chapter = scenario.chapter) {
  const server = fakeServer([CHALLENGE, SESSION_CREATE], chapter === scenario.chapter ? {} : { later: chapter });
  const state = await open(server, null, chapter);
  const recovery = (await readLocalRecovery(state)).map((item) => item.disposition === "retained_from_earlier_journal"
    ? item.text : item.disposition);
  close(state);
  return { requests: server.requests, recovery };
}

/**
 * Opens a new tab that takes over the closed tab of `editorSessionId`, then closes it. It gives the Session, the
 * shown text, the requests, and the shown recovery texts.
 */
async function takeTab(editorSessionId: string, chapter = scenario.chapter) {
  const server = fakeServer([CHALLENGE, sessionRead(editorSessionId)]);
  const state = await open(server, null, chapter);
  const recovery = (await readLocalRecovery(state)).map(({ text }) => text);
  close(state);
  return { session: state.session.editor_session.editor_session_id, body: state.openedProjection.body,
    requests: server.requests, recovery };
}

const opened = [CHALLENGE, SESSION_CREATE];
const partitionsOf = (...indexes: number[]) => indexes.map((index) => partitionOf(createdSession(index)));
const scanned = (...partitions: string[]) => Object.fromEntries(partitions.map((partition) => [partition, "scanned"]));

/**
 * Removes the seen mark of a partition, as for rows that an earlier client wrote. No load takes such a partition over,
 * so the scan keeps its text in local recovery (ADR 0122).
 */
async function forgetSeen(partition = CLOSED) {
  const database = await requestResult(indexedDB.open(scenario.journalName)) as IDBDatabase;
  const transaction = database.transaction("metadata", "readwrite");
  transaction.objectStore("metadata").delete(partitionSeenKey(partition));
  await new Promise((done) => { transaction.oncomplete = done; });
  database.close();
}

/** Writes one row of the metadata store of the Journal. */
async function putMetadata(row: { key: string }) {
  const database = await requestResult(indexedDB.open(scenario.journalName)) as IDBDatabase;
  const transaction = database.transaction("metadata", "readwrite");
  transaction.objectStore("metadata").put(row);
  await new Promise((done) => { transaction.oncomplete = done; });
  database.close();
}

/** A recovery row of a removed Chapter in the closed partition, with the text `text` when it has one. */
function removedChapterRow(text?: string) {
  const value = { disposition: "retained_from_removed_chapter", format_version: 1,
    project_scope: scenario.project.project_scope, journal_partition_id: CLOSED, chapter_id: PROPOSAL,
    closed_through_sequence: 1, ...(text === undefined ? {} : { text }) } satisfies RemovedChapterText;
  return { key: removedChapterKey(value), value };
}

/** Counts the scan locks (mode `shared`) that this page asks for, by Session. */
function countScanLocks() {
  const asked: string[] = [];
  const request = LockManager.prototype.request;
  vi.spyOn(LockManager.prototype, "request").mockImplementation(function (this: LockManager, ...args: unknown[]) {
    const options = args[1] as LockOptions | undefined;
    if (typeof options === "object" && options.mode === "shared") asked.push(String(args[0]));
    return (request as (...values: unknown[]) => Promise<unknown>).apply(this, args);
  } as typeof LockManager.prototype.request);
  return asked;
}

it("shows the text of a closed tab of an earlier client with a frozen group and a later record in local recovery",
  async () => {
    const partition = await closedTab("frozen");
    await forgetSeen();
    const server = fakeServer([CHALLENGE, SESSION_CREATE]);

    const state = await open(server, null);

    expect({ session: state.session.editor_session.editor_session_id, requests: server.requests,
      recovery: await readLocalRecovery(state) }).toEqual({ session: NEW_SESSION,
      requests: [CHALLENGE, SESSION_CREATE], recovery: [{ format_version: 1,
        disposition: "retained_from_earlier_journal", project_scope: scenario.project.project_scope,
        journal_partition_id: partition.partition.journal_partition_id, text: "Base!?" }] });
  });

// Part 1 rows, for a partition that no load takes over: rows of an earlier client, with no seen mark (row 14 of
// part 1). A group that the Server applied with a lost answer is the group with no answer of this browser. The
// Server gets no request of the closed partition, and two more loads show the same one row. Each load marks the
// partition of the earlier new tab, which closed with no work. A partition of this client with no work is row 1.
it.each([
  ["records with no group", "records", false, [["closed", "Base!?"]]],
  ["a group with no answer and a record that follows it", "frozen", false, [["closed", "Base!?"]]],
  ["a group with no answer and no later record", "sent", false, [["closed", "Base!"]]],
  ["a conflicted group", "conflicted", false, [["closed", "Base!"]]],
  ["only a decision flight", "decision", false, []],
  ["no record", "nothing", true, []],
] as const)("retains the text of a closed tab with %s one time and sends none of it",
  async (_name, kind, seen, texts) => {
    await closedTab(kind);
    if (!seen) await forgetSeen();
    const loads = [await newTab(), await newTab(), await newTab()];
    const shown = texts.map(([, text]) => text);
    expect({ loads, stored: await stored() }).toEqual({
      loads: [{ requests: opened, recovery: shown }, { requests: opened, recovery: shown },
        { requests: opened, recovery: shown }],
      stored: { texts, marks: scanned(CLOSED, ...partitionsOf(1, 2)),
        seen: [...seen ? [CLOSED] : [], ...partitionsOf(1, 2, 3)] } });
  });

// A closed partition costs one examination one time: the next load asks for no lock of it.
it("asks for no lock of a closed partition that a scan examined", async () => {
  await closedTab("nothing");
  const first = countScanLocks();
  await newTab();
  const firstLocks = [...first];
  vi.restoreAllMocks();
  const second = countScanLocks();
  await newTab();

  expect({ firstLocks, second }).toEqual({ firstLocks: [`storyos-editor-session:${SESSION}`],
    second: [`storyos-editor-session:${NEW_SESSION}`] });
});

// Row 8 of part 1, and row 9 (T14): the reload of the closed tab puts its text on the later Revision in a new Session
// (ADR 0107). The page leaves the stored Session with the mark `left`, so a new tab takes over the new Session, and
// never the stored one.
it("takes over the Session of a catch-up copy, and never the partition that it left", async () => {
  await closedTab("records");
  const reload = fakeServer([SESSION_READ, CHALLENGE, SESSION_CREATE], { later: LATER_CHAPTER });
  const copied = await open(reload, SESSION, LATER_CHAPTER);
  const shown = [copied.session.editor_session.editor_session_id, copied.openedProjection.body, reload.requests];
  close(copied);

  const take = fakeServer([CHALLENGE, sessionRead(NEW_SESSION)]);
  const state = await open(take, null, LATER_CHAPTER);

  expect({ shown, session: state.session.editor_session.editor_session_id, body: state.openedProjection.body,
    requests: take.requests, recovery: await readLocalRecovery(state), marks: (await stored()).marks }).toEqual({
    shown: [NEW_SESSION, "Base!?\nLater", [SESSION_READ, CHALLENGE, SESSION_CREATE]], session: NEW_SESSION,
    body: "Base!?\nLater", requests: [CHALLENGE, sessionRead(NEW_SESSION)], recovery: [], marks: { [CLOSED]: "left" } });
});

// Ticket criterion 4, and row C "before": the tab of the Session is open (or reloaded first). After that tab closes,
// the next new tab takes the work over.
it("takes nothing of a partition whose Session another open tab has, and takes it over after that tab closes",
  async () => {
    await closedTab("records");
    const release = await holdInOtherPage(SESSION);
    const held = await newTab();
    const during = await stored();
    release();

    const take = fakeServer([CHALLENGE, SESSION_READ]);
    const state = await open(take, null);

    expect({ held, during: [during.texts, during.marks], session: state.session.editor_session.editor_session_id,
      body: state.openedProjection.body, requests: take.requests, stored: (await stored()).texts }).toEqual({
      held: { requests: opened, recovery: [] }, during: [[], {}], session: SESSION, body: "Base!?",
      requests: [CHALLENGE, SESSION_READ], stored: [] });
  });

// Finding 1: a tab reloads while the scan of a new tab holds the lock of its Session in the mode `shared`. The rows of
// an earlier client (no seen mark) let a scan retain the partition before the reload.
it("opens the stored Session of a reload after a scan of another page, and removes what the scans wrote", async () => {
  await closedTab("records");
  await forgetSeen();
  // A scan of this page ended before the reload, as for a tab that the browser discarded.
  await newTab();
  const scannedRows = (await stored()).texts;
  const release = await holdInOtherPage(SESSION, "shared");
  const reload = fakeServer([SESSION_READ]);
  sessionStorage.setItem(ACTIVE_KEY, SESSION);
  const opening = openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
    chapter: scenario.chapter, profile: scenario.profile, fetchImpl: reload.fetchImpl });
  await expect.poll(async () => (await navigator.locks.query()).pending?.some((lock) =>
    lock.name === `storyos-editor-session:${SESSION}` && lock.mode === "exclusive")).toBe(true);
  const waited = [...reload.requests];
  release();
  const state = await opening;
  requireEditorReady(state);
  trackDatabase(state.database, databases);

  expect({ scannedRows, waited, body: state.openedProjection.body, session: state.session.editor_session.editor_session_id,
    requests: reload.requests, recovery: await readLocalRecovery(state), marks: (await stored()).marks }).toEqual({
    scannedRows: [["closed", "Base!?"]], waited: [], body: "Base!?", session: SESSION, requests: [SESSION_READ],
    recovery: [], marks: {} });
});

// The scan of another page holds the lock `shared`, so the scan of this page examines the partition too, and writes the
// same rows.
it("retains a closed partition while the scan of another page holds its lock", async () => {
  await closedTab("records");
  await forgetSeen();
  const release = await holdInOtherPage(SESSION, "shared");
  try {
    expect(await newTab()).toEqual({ requests: opened, recovery: ["Base!?"] });
  } finally {
    release();
  }
});

// Finding 1 of the second review: a scan before the reload, as for a tab that the browser discarded, and another tab
// saved the Chapter. The reload removes what the scan wrote first, so its catch-up copies the text to the later Revision.
it("copies the text of a reload to the later Revision after a scan, and sends it in one Author Edit", async () => {
  await closedTab("records");
  await forgetSeen();
  await newTab();
  const scannedRows = (await stored()).texts;
  const reload = fakeServer([SESSION_READ, CHALLENGE, SESSION_CREATE, AUTHOR_EDIT], { later: LATER_CHAPTER });
  const state = await open(reload, SESSION, LATER_CHAPTER);
  void submitOnePendingAuthorEdit({ workspace: state, baseUrl: location.origin, fetchImpl: reload.fetchImpl })
    .catch(() => undefined);
  await expect.poll(() => reload.requests.includes(AUTHOR_EDIT)).toBe(true);

  expect({ scannedRows, body: state.openedProjection.body, session: state.session.editor_session.editor_session_id,
    edits: reload.requests.filter((name) => name === AUTHOR_EDIT).length, recovery: await readLocalRecovery(state),
    marks: (await stored()).marks }).toEqual({ scannedRows: [["closed", "Base!?"]], body: "Base!?\nLater",
    session: createdSession(2), edits: 1, recovery: [], marks: { [CLOSED]: "left" } });
});

it("copies a first-line edit of a closed tab to the later Revision, and keeps the text of the other tab", async () => {
  await closedTab("first_line");
  const server = fakeServer([SESSION_READ, CHALLENGE, SESSION_CREATE, AUTHOR_EDIT], { later: LATER_CHAPTER });
  const state = await open(server, SESSION, LATER_CHAPTER);
  expect({ blocks: state.openedProjection.blocks, marks: (await stored()).marks }).toEqual({
    blocks: [{ manuscript_block_id: BLOCK, block_kind: "paragraph", text: "Base", first_line: "flush" },
      { manuscript_block_id: LATER_BLOCK, block_kind: "paragraph", text: "Later" }],
    marks: { [CLOSED]: "left" } });
  close(state);
});

// Finding 3 of the second review: a recovery row is not work that a take-over sends, so it does not keep a partition
// from its mark, and the next load asks for no lock of it.
it("marks a seen partition whose only row is a recovery row of a removed Chapter", async () => {
  await closedTab("nothing");
  await putMetadata(removedChapterRow());
  await newTab();
  const second = countScanLocks();
  await newTab();

  expect({ second, marks: (await stored()).marks }).toEqual({ second: [`storyos-editor-session:${NEW_SESSION}`],
    marks: scanned(CLOSED, partitionOf(NEW_SESSION)) });
});

// The take removes only the rows of the scan: a recovery row of a removed Chapter in the same partition stays.
it("keeps the recovery row of a removed Chapter when a reload removes what a scan wrote", async () => {
  await closedTab("records");
  await forgetSeen();
  await putMetadata(removedChapterRow("Gone"));
  await newTab();
  const scannedRows = (await stored()).texts;
  const state = await open(fakeServer([SESSION_READ]), SESSION);

  expect({ scannedRows, body: state.openedProjection.body, stored: await stored() }).toEqual({
    scannedRows: [["closed", "Base!?"], ["closed", "Gone"]], body: "Base!?",
    stored: { texts: [["closed", "Gone"]], marks: {}, seen: [CLOSED, ...partitionsOf(1)] } });
});

// An unresolved Withdrawal is work that a take-over sends, so a new tab takes over a seen partition with only that
// work, and the partition gets no mark.
it("takes over a seen partition whose only work is an unresolved Withdrawal", async () => {
  await closedTab("nothing");
  await putMetadata({ key: `withdraw:${CLOSED}:${PROPOSAL}:${LATER_REVISION}`, settlement: "unresolved" } as
    { key: string });

  expect({ load: await takeTab(SESSION), marks: (await stored()).marks }).toEqual({ load: { session: SESSION,
    body: "Base", requests: [CHALLENGE, SESSION_READ], recovery: [] }, marks: {} });
});

// Finding 1, the queue: two pages of one Session (after "Duplicate tab") reload while a scan holds `shared`.
it("opens a new Session at once when the request of another page waits before it for the stored Session", async () => {
  await closedTab("records");
  const scan = await holdInOtherPage(SESSION, "shared");
  const frame = document.createElement("iframe");
  document.body.append(frame);
  let endOther!: () => void;
  void frame.contentWindow!.navigator.locks.request(`storyos-editor-session:${SESSION}`, () =>
    new Promise<void>((done) => { endOther = done; }));
  await expect.poll(async () => (await navigator.locks.query()).pending?.length).toBe(1);
  try {
    const server = fakeServer([CHALLENGE, SESSION_CREATE]);
    const state = await open(server, SESSION);
    expect({ session: state.session.editor_session.editor_session_id, requests: server.requests }).toEqual({
      session: NEW_SESSION, requests: [CHALLENGE, SESSION_CREATE] });
  } finally {
    scan();
    await expect.poll(() => endOther !== undefined).toBe(true);
    endOther();
    frame.remove();
  }
});

/** Closes the tab of `SESSION` with records, then reloads it on the later Revision with the stop `stop`. */
async function stoppedCopy(stop: () => void) {
  await closedTab("records");
  stop();
  const reload = fakeServer([SESSION_READ, CHALLENGE, SESSION_CREATE], { later: LATER_CHAPTER });
  sessionStorage.setItem(ACTIVE_KEY, SESSION);
  const stopped = await openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
    chapter: LATER_CHAPTER, profile: scenario.profile, fetchImpl: reload.fetchImpl });
  vi.restoreAllMocks();
  // The failed open ends the lock of the new Session. The page keeps the lock of the stored Session.
  await expect.poll(async () => (await navigator.locks.query()).held?.map((lock) => lock.name))
    .toEqual([`storyos-editor-session:${SESSION}`]);
  return { stopped: stopped.kind, requests: reload.requests };
}

// Finding 2: the copy stops before its end. The stored Session has no mark, so the reload copies again from it, and the
// partial copy keeps the mark `copying`. A later new tab shows the text one time.
it.each([
  ["in the copy", () => {
    const transaction = IDBDatabase.prototype.transaction;
    vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (this: IDBDatabase,
      ...args: Parameters<IDBDatabase["transaction"]>) {
      if (Array.isArray(args[0]) && args[0].includes("intents") && args[1] === "readwrite") {
        throw new Error("The page stopped in the copy");
      }
      return transaction.apply(this, args);
    });
  }],
  // The stop aborts the transaction of the mark `left` at the removal of the mark `copying`. One transaction keeps
  // the stored Session with no mark; two would leave the stored Session and keep the copy from each scan.
  ["in the transaction of the mark", () => {
    const remove = IDBObjectStore.prototype.delete;
    vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(function (this: IDBObjectStore,
      ...args: Parameters<IDBObjectStore["delete"]>) {
      if (args[0] === partitionMarkKey(partitionOf(NEW_SESSION))) {
        this.transaction.abort();
        throw new Error("The page stopped");
      }
      return remove.apply(this, args);
    });
  }],
] as const)("copies again from the stored Session when the copy stops %s", async (_name, stop) => {
  const first = await stoppedCopy(stop);
  const reload = fakeServer([SESSION_READ, CHALLENGE, SESSION_CREATE], { later: LATER_CHAPTER });
  const state = await open(reload, SESSION, LATER_CHAPTER);
  const shown = { body: state.openedProjection.body, session: state.session.editor_session.editor_session_id,
    requests: reload.requests, recovery: await readLocalRecovery(state) };
  close(state);
  const later = await takeTab(createdSession(2), LATER_CHAPTER);

  const [stoppedPartition] = partitionsOf(1);
  expect({ first, shown, later, marks: (await stored()).marks }).toEqual({
    first: { stopped: "editor-read-only-recovery", requests: [SESSION_READ, CHALLENGE, SESSION_CREATE] },
    shown: { body: "Base!?\nLater", session: createdSession(2), requests: [SESSION_READ, CHALLENGE, SESSION_CREATE],
      recovery: [] },
    later: { session: createdSession(2), body: "Base!?\nLater", requests: [CHALLENGE, sessionRead(createdSession(2))],
      recovery: [] },
    marks: { [CLOSED]: "left", [stoppedPartition!]: "copying" } });
});

// Finding 2: the page stops after the mark `left` and before it stores the new Session. The reload goes on in the new
// Session, which has the text, and sends it.
it("goes on in the new Session when the page stops before it stores the new Session", async () => {
  const setItem = Storage.prototype.setItem;
  const first = await stoppedCopy(() => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === ACTIVE_KEY && value === NEW_SESSION) throw new Error("The page stopped");
      return setItem.call(this, key, value);
    });
  });
  const reload = fakeServer([SESSION_READ, sessionRead(NEW_SESSION), CHALLENGE, AUTHOR_EDIT]);
  const state = await open(reload, SESSION, LATER_CHAPTER);
  void submitOnePendingAuthorEdit({ workspace: state, baseUrl: location.origin, fetchImpl: reload.fetchImpl })
    .catch(() => undefined);
  await expect.poll(() => reload.requests.includes(AUTHOR_EDIT)).toBe(true);

  expect({ first, body: state.openedProjection.body, session: state.session.editor_session.editor_session_id,
    requests: reload.requests, recovery: await readLocalRecovery(state), marks: (await stored()).marks }).toEqual({
    first: { stopped: "editor-read-only-recovery", requests: [SESSION_READ, CHALLENGE, SESSION_CREATE] },
    body: "Base!?\nLater", session: NEW_SESSION, requests: [sessionRead(NEW_SESSION), CHALLENGE, AUTHOR_EDIT],
    recovery: [], marks: { [CLOSED]: "left" } });
});

// Finding 2: after the same stop, a new tab examined the new Session before the reload. The reload takes the lock of
// that Session, removes what the scan wrote, and goes on in it.
it("goes on in the new Session after the same stop when a scan examined it", async () => {
  const setItem = Storage.prototype.setItem;
  await stoppedCopy(() => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === ACTIVE_KEY && value === NEW_SESSION) throw new Error("The page stopped");
      return setItem.call(this, key, value);
    });
  });
  releaseEditorSession(SESSION);
  // The rows of an earlier client, so that the new tab retains the new Session and does not take it over.
  await forgetSeen(partitionOf(NEW_SESSION));
  const scan = await newTab(LATER_CHAPTER);
  const reload = fakeServer([sessionRead(NEW_SESSION)]);
  const state = await open(reload, SESSION, LATER_CHAPTER);

  expect({ scan, session: state.session.editor_session.editor_session_id, body: state.openedProjection.body,
    requests: reload.requests, recovery: await readLocalRecovery(state), marks: (await stored()).marks }).toEqual({
    scan: { requests: opened, recovery: ["Base!?\nLater"] }, session: NEW_SESSION, body: "Base!?\nLater",
    requests: [sessionRead(NEW_SESSION)], recovery: [], marks: { [CLOSED]: "left" } });
});

// The reload goes on in the new Session, and its catch-up to a later Revision stops at the same point. The next reload
// follows the two marks `left` and opens the last Session with the text.
it("follows each mark `left` of two stopped copies and opens the last Session", async () => {
  const setItem = Storage.prototype.setItem;
  const stopAt = (sessionId: string) => vi.spyOn(Storage.prototype, "setItem").mockImplementation(
    function (this: Storage, key: string, value: string) {
      if (key === ACTIVE_KEY && value === sessionId) throw new Error("The page stopped");
      return setItem.call(this, key, value);
    });
  await stoppedCopy(() => { stopAt(NEW_SESSION); });
  stopAt(createdSession(2));
  const second = fakeServer([sessionRead(NEW_SESSION), CHALLENGE, SESSION_CREATE], { later: LAST_CHAPTER });
  sessionStorage.setItem(ACTIVE_KEY, SESSION);
  const stopped = await openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
    chapter: LAST_CHAPTER, profile: scenario.profile, fetchImpl: second.fetchImpl });
  vi.restoreAllMocks();
  const reload = fakeServer([sessionRead(createdSession(2))]);
  const state = await open(reload, SESSION, LAST_CHAPTER);

  expect({ stopped: [stopped.kind, second.requests], session: state.session.editor_session.editor_session_id,
    body: state.openedProjection.body, requests: reload.requests, recovery: await readLocalRecovery(state),
    marks: (await stored()).marks }).toEqual({
    stopped: ["editor-read-only-recovery", [sessionRead(NEW_SESSION), CHALLENGE, SESSION_CREATE]],
    session: createdSession(2), body: "Base!?\nLater\nLast", requests: [sessionRead(createdSession(2))], recovery: [],
    marks: { [CLOSED]: "left", [partitionOf(NEW_SESSION)]: "left" } });
});

// Finding 3: the lock of a new Session comes before its partition row.
it("writes no partition row for a new Session whose lock another page holds", async () => {
  const release = await holdInOtherPage(NEW_SESSION);
  try {
    sessionStorage.removeItem(ACTIVE_KEY);
    const server = fakeServer([CHALLENGE, SESSION_CREATE]);
    const state = await openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
      chapter: scenario.chapter, profile: scenario.profile, fetchImpl: server.fetchImpl });
    const database = await requestResult(indexedDB.open(scenario.journalName)) as IDBDatabase;
    const partitions = await requestResult(database.transaction("partitions").objectStore("partitions").getAllKeys());
    database.close();

    expect({ state: state.kind, requests: server.requests, partitions, seen: (await stored()).seen }).toEqual({
      state: "editor-read-only-recovery", requests: [CHALLENGE, SESSION_CREATE], partitions: [], seen: [] });
  } finally {
    release();
  }
});

// Row 18: the read of the Journal throws while the retain holds the lock of the closed Session. The open of a load
// ends the earlier locks of the page at its end (`releaseEarlierEditorSessions`), so the direct call shows the end of
// the lock of the retain itself.
it("ends the lock of each partition that it examined when the retain throws, and the load opens", async () => {
  await closedTab("records");
  await forgetSeen();
  const transaction = IDBDatabase.prototype.transaction;
  const request = LockManager.prototype.request;
  let scanning = 0;
  vi.spyOn(LockManager.prototype, "request").mockImplementation(function (this: LockManager, ...args: unknown[]) {
    const options = args[1] as LockOptions | undefined;
    if (typeof options !== "object" || options.mode !== "shared") {
      return (request as (...values: unknown[]) => Promise<unknown>).apply(this, args);
    }
    const callback = args[2] as (lock: Lock | null) => Promise<void> | undefined;
    return (request as (...values: unknown[]) => Promise<unknown>).call(this, args[0], options, (lock: Lock | null) => {
      if (lock === null) return callback(lock);
      scanning += 1;
      return Promise.resolve(callback(lock)).finally(() => { scanning -= 1; });
    });
  } as typeof LockManager.prototype.request);
  vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (this: IDBDatabase,
    ...args: Parameters<IDBDatabase["transaction"]>) {
    if (scanning > 0 && JSON.stringify(args[0]) === JSON.stringify(["partitions", "metadata"])) {
      throw new Error("The read failed");
    }
    return transaction.apply(this, args);
  });
  const journal = await requestResult(indexedDB.open(scenario.journalName)) as IDBDatabase;
  const thrown = await scanClosedTabs(journal, crypto, scenario.profile.max_json_string_utf8_bytes, retainOnly)
    .then(() => "none", (error: Error) => error.message);
  journal.close();
  await expect.poll(async () => (await navigator.locks.query()).held?.length).toBe(0);
  const failed = await newTab();
  vi.restoreAllMocks();

  const later = await newTab();

  expect({ thrown, failed, later }).toEqual({ thrown: "The read failed",
    failed: { requests: opened, recovery: [] }, later: { requests: opened, recovery: ["Base!?"] } });
});

// Finding 4: a partition whose rows the client cannot read gets no mark, so its work stays for a later load.
it("does not mark a closed partition whose rows the client cannot read", async () => {
  await closedTab("records");
  const database = await requestResult(indexedDB.open(scenario.journalName)) as IDBDatabase;
  const transaction = database.transaction("payload_chains", "readwrite");
  const chains = transaction.objectStore("payload_chains");
  // With no payload chain, the client cannot read the text of a record.
  chains.clear();
  await new Promise((done) => { transaction.oncomplete = done; });
  database.close();

  const load = await newTab();
  // Finding 4: the end of a take-over that the next load repeats writes no mark for such a partition either.
  const journal = await requestResult(indexedDB.open(scenario.journalName)) as IDBDatabase;
  await retainTakenWork(journal, CLOSED, crypto, scenario.profile.max_json_string_utf8_bytes);
  journal.close();

  expect({ load, stored: await stored() }).toEqual({ load: { requests: opened, recovery: [] },
    stored: { texts: [], marks: {}, seen: [CLOSED, ...partitionsOf(1)] } });
});

// Row 13: two loads of this page examine the partitions at the same time. The two writes have the same keys, so the
// test counts the writes of text rows.
it("retains a closed partition one time when two loads examine it at the same time", async () => {
  await closedTab("records");
  await forgetSeen();
  const put = IDBObjectStore.prototype.put;
  const writes: string[] = [];
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore,
    ...args: Parameters<IDBObjectStore["put"]>) {
    const key = (args[0] as { key?: unknown }).key;
    if (typeof key === "string" && key.startsWith("local_retained_recovery:")) writes.push(key);
    return put.apply(this, args);
  });
  const journals = await Promise.all([1, 2].map(() => requestResult(indexedDB.open(scenario.journalName)))) as
    IDBDatabase[];
  await Promise.all(journals.map((journal) =>
    scanClosedTabs(journal, crypto, scenario.profile.max_json_string_utf8_bytes, retainOnly)));
  for (const journal of journals) journal.close();
  vi.restoreAllMocks();

  const { texts, marks } = await stored();
  expect({ writes: writes.length, texts, marks, held: (await navigator.locks.query()).held?.map((lock) => lock.name) })
    .toEqual({ writes: 1, texts: [["closed", "Base!?"]], marks: scanned(CLOSED), held: [] });
});

// Without Web Locks, the client cannot tell a closed tab from an open one (`lockEditorSession`).
it("retains nothing of a closed tab when the browser has no Web Locks", async () => {
  await closedTab("records");
  Object.defineProperty(navigator, "locks", { value: undefined, configurable: true });
  try {
    expect({ load: await newTab(), stored: (await stored()).texts }).toEqual({
      load: { requests: opened, recovery: [] }, stored: [] });
  } finally {
    Reflect.deleteProperty(navigator, "locks");
  }
});

// Part 2 of #2261 (ADR 0122): a load with no stored Session takes over the closed tab with the newest record.

/**
 * Leaves a second closed tab, of `NEW_SESSION`, with work that is newer than each record of `SESSION`: the record
 * "Base!", or an Acceptance with no answer (its time is the time of the test).
 */
async function newerClosedTab(work: "record" | "decision" = "record") {
  const server = fakeServer([CHALLENGE, SESSION_CREATE]);
  sessionStorage.removeItem(ACTIVE_KEY);
  const state = await openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
    chapter: scenario.chapter, profile: scenario.profile, fetchImpl: server.fetchImpl, takeOver: false });
  requireEditorReady(state);
  if (work === "record") await appendAuthorEdit(state, { ...FIRST_APPEND_EDIT, createdAt: "2026-08-15T09:00:00.000Z" });
  else await decide(state, 1, PROPOSAL, "unsettled");
  close(state);
}

/** Records the name and mode of each lock that this page asks for. */
function recordLocks() {
  const asked: string[] = [];
  const request = LockManager.prototype.request;
  vi.spyOn(LockManager.prototype, "request").mockImplementation(function (this: LockManager, ...args: unknown[]) {
    const options = args[1] as LockOptions | undefined;
    asked.push(`${String(args[0])} ${typeof options === "object" ? options.mode ?? "exclusive" : "exclusive"}`);
    return (request as (...values: unknown[]) => Promise<unknown>).apply(this, args);
  } as typeof LockManager.prototype.request);
  return asked;
}

// Ticket criterion 3, and row 12: the newest candidate is taken. The other one is in local recovery one time, also
// after two more loads, which take over the newest again because its tab did not send.
it("takes over the closed tab with the newest record, and retains the other one time", async () => {
  await closedTab("records");
  await newerClosedTab();

  const loads = [await takeTab(NEW_SESSION), await takeTab(NEW_SESSION), await takeTab(NEW_SESSION)];

  const taken = { session: NEW_SESSION, body: "Base!", requests: [CHALLENGE, sessionRead(NEW_SESSION)],
    recovery: ["Base!?"] };
  expect({ loads, stored: await stored() }).toEqual({ loads: [taken, taken, taken],
    stored: { texts: [["closed", "Base!?"]], marks: scanned(CLOSED), seen: [CLOSED, partitionOf(NEW_SESSION)] } });
});

// Finding 6: the time of a decision flight counts as the time of a record.
it("takes over the closed tab whose newest work is a decision flight", async () => {
  await closedTab("records");
  await newerClosedTab("decision");

  expect({ load: await takeTab(NEW_SESSION), marks: (await stored()).marks }).toEqual({ load: { session: NEW_SESSION,
    body: "Base", requests: [CHALLENGE, sessionRead(NEW_SESSION)], recovery: ["Base!?"] }, marks: scanned(CLOSED) });
});

// Finding 7: only a load with no stored Session takes over. A tab whose stored Session another page has (after
// "Duplicate tab") opens a new Session, and the closed tab waits with no mark.
it("takes over nothing in a tab whose stored Session another page has", async () => {
  await closedTab("records");
  await newerClosedTab();
  const other = await holdInOtherPage(SESSION);
  try {
    const server = fakeServer([CHALLENGE, SESSION_CREATE]);
    const state = await open(server, SESSION);
    expect({ session: state.session.editor_session.editor_session_id, requests: server.requests,
      marks: (await stored()).marks }).toEqual({ session: createdSession(2), requests: opened, marks: {} });
  } finally {
    other();
  }
});

// Row 8 of the table: a conflicted group. The take-over copies the text to the later Revision, as a reload does.
it("takes over a closed tab with a conflicted group, and copies its text to the later Revision", async () => {
  await closedTab("conflicted");
  const server = fakeServer([CHALLENGE, SESSION_READ, SESSION_CREATE], { later: LATER_CHAPTER });
  const state = await open(server, null, LATER_CHAPTER);

  expect({ session: state.session.editor_session.editor_session_id, body: state.openedProjection.body,
    requests: server.requests, marks: (await stored()).marks }).toEqual({ session: NEW_SESSION,
    body: "Base!\nLater", requests: [CHALLENGE, SESSION_READ, SESSION_CREATE], marks: { [CLOSED]: "left" } });
});

// T15: the copy of a reload stopped, so the stored Session has no mark. A new tab takes it over and copies again.
it("takes over the stored Session of a stopped copy, and copies again", async () => {
  await stoppedCopy(() => {
    vi.spyOn(IDBObjectStore.prototype, "delete").mockImplementation(function (this: IDBObjectStore) {
      this.transaction.abort();
      throw new Error("The page stopped");
    });
  });
  releaseEditorSession(SESSION);
  const server = fakeServer([CHALLENGE, SESSION_READ, SESSION_CREATE], { later: LATER_CHAPTER });
  const state = await open(server, null, LATER_CHAPTER);

  expect({ session: state.session.editor_session.editor_session_id, body: state.openedProjection.body,
    requests: server.requests, marks: (await stored()).marks }).toEqual({ session: createdSession(2),
    body: "Base!?\nLater", requests: [CHALLENGE, SESSION_READ, SESSION_CREATE],
    marks: { [CLOSED]: "left", [partitionOf(NEW_SESSION)]: "copying" } });
});

// Row 9: a marked partition is never a candidate.
it.each(["scanned", "retained", "copying", "left"] as const)("takes over no partition with the mark `%s`",
  async (by) => {
    await closedTab("records");
    await putMetadata({ key: partitionMarkKey(CLOSED), value: by === "left"
      ? { by, to: { editor_session_id: PROPOSAL, journal_partition_id: partitionOf(PROPOSAL) } } : { by } } as
      { key: string });

    expect(await newTab()).toEqual({ requests: opened, recovery: [] });
  });

// Point 1 of the answer to the rules, the transient class: a load that can give another answer later writes nothing.
// The same load opens a new Session, and the next new tab takes the partition over.
it.each([["the Server is unavailable", "unavailable"], ["the request fails", "lost"],
  ["a proxy answers with a page", "page"], ["a proxy answers 404 with a page", "missing"],
  ["the Server answers 409", "conflict"], ["the Server answers 422", "challenge"]] as const)(
  "opens a new Session and keeps the partition for the next new tab when %s at the take-over", async (_name, read) => {
    await closedTab("records");
    const server = fakeServer([CHALLENGE, SESSION_READ, SESSION_CREATE], { read });
    const state = await open(server, null);
    const shown = { session: state.session.editor_session.editor_session_id, requests: server.requests,
      recovery: await readLocalRecovery(state), marks: (await stored()).marks, stored: sessionStorage.getItem(ACTIVE_KEY) };
    close(state);

    expect({ shown, next: await takeTab(SESSION) }).toEqual({ shown: { session: NEW_SESSION,
      requests: [CHALLENGE, SESSION_READ, SESSION_CREATE], recovery: [], marks: {}, stored: NEW_SESSION },
      next: { session: SESSION, body: "Base!?", requests: [CHALLENGE, SESSION_READ], recovery: [] } });
  });

// The second start of the same load fails too: the page keeps no lock of the taken Session, so the next load of this
// page takes it over.
it("ends the lock of the taken Session when the new Session of the same load does not open", async () => {
  await closedTab("records");
  sessionStorage.removeItem(ACTIVE_KEY);
  const server = fakeServer([CHALLENGE, SESSION_READ, SESSION_CREATE], { read: "unavailable", create: "unavailable" });
  const failed = await openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
    chapter: scenario.chapter, profile: scenario.profile, fetchImpl: server.fetchImpl });

  expect({ failed: failed.kind, requests: server.requests,
    held: (await navigator.locks.query()).held?.map((lock) => lock.name), next: await takeTab(SESSION) }).toEqual({
    failed: "editor-read-only-recovery", requests: [CHALLENGE, SESSION_READ, SESSION_CREATE], held: [],
    next: { session: SESSION, body: "Base!?", requests: [CHALLENGE, SESSION_READ], recovery: [] } });
});

// Point 1, the class of a failure that the next load repeats: the Server refuses the Session (404), or its answer does
// not fit. The text goes to local recovery with the mark `scanned`, and the next new tab asks for no lock of it. The
// rows of a group that the Server applied with a lost answer are the rows of a group with no answer.
it.each([
  ["the Server refuses the Session with records", "records", "refused", "Base!?"],
  ["the Server refuses the Session with a group with no answer", "sent", "refused", "Base!"],
  ["the Server refuses the Session with a group and a record that follows", "frozen", "refused", "Base!?"],
  ["the Server refuses the Session with a conflicted group", "conflicted", "refused", "Base!"],
  ["the Session answer does not fit", "records", "invalid", "Base!?"],
] as const)("retains the text and opens a new Session when %s at the take-over", async (_name, kind, read, text) => {
    await closedTab(kind);
    const server = fakeServer([CHALLENGE, SESSION_READ, SESSION_CREATE], { read });
    const state = await open(server, null);
    const shown = { session: state.session.editor_session.editor_session_id, requests: server.requests,
      recovery: (await readLocalRecovery(state)).map(({ text }) => text), marks: (await stored()).marks };
    close(state);
    const locks = recordLocks();
    await newTab();

    expect({ shown, locks }).toEqual({ shown: { session: NEW_SESSION,
      requests: [CHALLENGE, SESSION_READ, SESSION_CREATE], recovery: [text], marks: scanned(CLOSED) },
      locks: [`storyos-editor-session:${NEW_SESSION} shared`, `storyos-editor-session:${createdSession(2)} exclusive`] });
  });

// Point 3 of the answer to the rule: an IndexedDB error is transient. The open of the taken Session fails at the write of
// its seen mark; nothing is written, and the next new tab takes the Session over.
it("writes nothing and opens a new Session when the take-over stops at an IndexedDB error", async () => {
  await closedTab("records");
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore,
    ...args: Parameters<IDBObjectStore["put"]>) {
    if ((args[0] as { key?: unknown }).key === partitionSeenKey(CLOSED)) {
      throw new DOMException("The disk is full", "QuotaExceededError");
    }
    return put.apply(this, args);
  });
  const server = fakeServer([CHALLENGE, SESSION_READ, SESSION_CREATE]);
  const state = await open(server, null);
  const shown = { session: state.session.editor_session.editor_session_id, requests: server.requests,
    recovery: await readLocalRecovery(state), marks: (await stored()).marks };
  close(state);
  vi.restoreAllMocks();

  expect({ shown, next: await takeTab(SESSION) }).toEqual({ shown: { session: NEW_SESSION,
    requests: [CHALLENGE, SESSION_READ, SESSION_CREATE], recovery: [], marks: {} },
    next: { session: SESSION, body: "Base!?", requests: [CHALLENGE, SESSION_READ], recovery: [] } });
});

// Finding 2: a page that stops its open before `finish` ends the lock of the taken Session, and writes nothing.
it("ends the lock of the taken Session when the page stops the open", async () => {
  await closedTab("records");
  sessionStorage.removeItem(ACTIVE_KEY);
  const server = fakeServer([CHALLENGE, SESSION_READ]);
  const opening = startEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
    profile: scenario.profile, fetchImpl: server.fetchImpl, takeOver: true });
  const taken = await opening.taken();
  await opening.abandon();

  expect({ taken, requests: server.requests, held: (await navigator.locks.query()).held?.map((lock) => lock.name),
    marks: (await stored()).marks, next: await takeTab(SESSION) }).toEqual({
    taken: { editor_session_id: SESSION, journal_partition_id: CLOSED }, requests: [CHALLENGE, SESSION_READ], held: [],
    marks: {}, next: { session: SESSION, body: "Base!?", requests: [CHALLENGE, SESSION_READ], recovery: [] } });
});

// Point 1, the ready class: the taker keeps the Session, so a second new tab opens a new Session with nothing of it.
it("opens a new Session with nothing of the taken Session in a second new tab while the taker is open", async () => {
  await closedTab("records");
  const taker = await open(fakeServer([CHALLENGE, SESSION_READ]), null);

  expect({ taker: taker.session.editor_session.editor_session_id, second: await newTab(), marks: (await stored()).marks })
    .toEqual({ taker: SESSION, second: { requests: opened, recovery: [] }, marks: {} });
});

// E1: the taker page closes in its open, before it stores the Session. The page ends the lock, and no mark is written,
// so the reload of the taker is a new tab that takes the Session over again.
it("takes the Session over again at the reload of a taker that closed in its open", async () => {
  await closedTab("records");
  const stalled = fakeServer([CHALLENGE, SESSION_READ], { read: "stalled" });
  sessionStorage.removeItem(ACTIVE_KEY);
  void openEditorWorkspace({ baseUrl: location.origin, project: scenario.project, chapter: scenario.chapter,
    profile: scenario.profile, fetchImpl: stalled.fetchImpl });
  await expect.poll(() => stalled.requests).toEqual([CHALLENGE, SESSION_READ]);
  const during = { stored: sessionStorage.getItem(ACTIVE_KEY), marks: (await stored()).marks,
    held: (await navigator.locks.query()).held?.map((lock) => lock.name) };
  releaseEditorSession(SESSION);

  expect({ during, reload: await takeTab(SESSION) }).toEqual({ during: { stored: null, marks: {},
    held: [`storyos-editor-session:${SESSION}`] },
    reload: { session: SESSION, body: "Base!?", requests: [CHALLENGE, SESSION_READ], recovery: [] } });
});

const WITHDRAWAL = `withdraw:${CLOSED}:${PROPOSAL}:${LATER_REVISION}`;

// R4 and row B: a third tab retains the chosen partition while this load waits for its lock, or another tab takes it
// over and settles its only work. The read with the lock sees the mark, or no open work, and the load does not take
// the Session.
it.each([
  ["marked it", async () => putMetadata({ key: partitionMarkKey(CLOSED), value: { by: "scanned" } } as { key: string }),
    { [CLOSED]: "scanned" }],
  ["settled its work", async () => {
    const database = await requestResult(indexedDB.open(scenario.journalName)) as IDBDatabase;
    const transaction = database.transaction("metadata", "readwrite");
    transaction.objectStore("metadata").delete(WITHDRAWAL);
    await new Promise((done) => { transaction.oncomplete = done; });
    database.close();
  }, {}],
] as const)("takes no Session whose partition another page %s while the load waited for its lock",
  async (_name, change, marks) => {
    await closedTab("nothing");
    await putMetadata({ key: WITHDRAWAL, settlement: "unresolved" } as { key: string });
    const scan = await holdInOtherPage(SESSION, "shared");
    const server = fakeServer([CHALLENGE, SESSION_CREATE]);
    sessionStorage.removeItem(ACTIVE_KEY);
    const opening = openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
      chapter: scenario.chapter, profile: scenario.profile, fetchImpl: server.fetchImpl });
    await expect.poll(async () => (await navigator.locks.query()).pending?.some((lock) =>
      lock.name === `storyos-editor-session:${SESSION}` && lock.mode === "exclusive")).toBe(true);
    await change();
    scan();
    const state = await opening;
    requireEditorReady(state);
    trackDatabase(state.database, databases);

    expect({ session: state.session.editor_session.editor_session_id, requests: server.requests,
      marks: (await stored()).marks, held: (await navigator.locks.query()).held?.map((lock) => lock.name) }).toEqual({
      session: NEW_SESSION, requests: opened, marks, held: [`storyos-editor-session:${NEW_SESSION}`] });
  });

// Rows B and C: the request of another page for the chosen Session is before the lock request of this load: another
// new tab, or the reload of the closed tab. The load takes none, and the other candidate is in local recovery.
it("takes no Session when the request of another page for it is first, and retains the other candidate", async () => {
  await closedTab("records");
  await newerClosedTab();
  // The scan of a third page holds the chosen Session, so the load waits in the queue for it.
  const scan = await holdInOtherPage(NEW_SESSION, "shared");
  const frame = document.createElement("iframe");
  document.body.append(frame);
  let endOther: (() => void) | undefined;
  const request = LockManager.prototype.request;
  vi.spyOn(LockManager.prototype, "request").mockImplementation(function (this: LockManager, ...args: unknown[]) {
    const options = args[1] as LockOptions | undefined;
    if (args[0] === `storyos-editor-session:${NEW_SESSION}` && typeof options === "object"
      && options.mode !== "shared" && endOther === undefined) {
      // The request of the other page comes just before the lock request of this load.
      void frame.contentWindow!.navigator.locks.request(String(args[0]), () =>
        new Promise<void>((done) => { endOther = done; }));
      endOther = () => undefined;
      return (async () => {
        await expect.poll(async () => (await navigator.locks.query()).pending?.length).toBe(1);
        return (request as (...values: unknown[]) => Promise<unknown>).apply(this, args);
      })();
    }
    return (request as (...values: unknown[]) => Promise<unknown>).apply(this, args);
  } as typeof LockManager.prototype.request);
  try {
    const server = fakeServer([CHALLENGE, SESSION_CREATE]);
    const state = await open(server, null);
    expect({ session: state.session.editor_session.editor_session_id, requests: server.requests,
      recovery: (await readLocalRecovery(state)).map(({ text }) => text), marks: (await stored()).marks }).toEqual({
      session: createdSession(2), requests: opened, recovery: ["Base!?"], marks: scanned(CLOSED) });
  } finally {
    scan();
    await expect.poll(async () => (await navigator.locks.query()).held?.some((lock) =>
      lock.name === `storyos-editor-session:${NEW_SESSION}`)).toBe(true);
    endOther!();
    frame.remove();
  }
});

// Row C, after: the closed tab reloads after the taker closed. The reload opens its Session.
it("opens the stored Session at the reload of the closed tab after a taker closed", async () => {
  await closedTab("records");
  await takeTab(SESSION);
  const reload = fakeServer([SESSION_READ]);
  const state = await open(reload, SESSION);

  expect({ session: state.session.editor_session.editor_session_id, body: state.openedProjection.body,
    requests: reload.requests }).toEqual({ session: SESSION, body: "Base!?", requests: [SESSION_READ] });
});

// Row C, during with the take-over first: the taker in another page has the Session. The reload of the closed tab gets
// no lock at once, and opens a new Session with nothing of it.
it("opens a new Session at once at the reload of the closed tab while the taker is open", async () => {
  await closedTab("records");
  const taker = await holdInOtherPage(SESSION);
  try {
    const reload = fakeServer([CHALLENGE, SESSION_CREATE]);
    const state = await open(reload, SESSION);
    expect({ session: state.session.editor_session.editor_session_id, requests: reload.requests,
      recovery: await readLocalRecovery(state) }).toEqual({ session: NEW_SESSION, requests: opened, recovery: [] });
  } finally {
    taker();
  }
});

// R8: a client of other revisions does not take the partition over, and its reload keeps what a scan wrote.
it("takes over no partition of other revisions, and keeps its scan rows at a reload of that client", async () => {
  await closedTab("records");
  const other = { ...clientRevisions(scenario.profile), limit_profile_revision: "another" };
  const journal = await requestResult(indexedDB.open(scenario.journalName)) as IDBDatabase;
  const chosen = await scanClosedTabs(journal, crypto, scenario.profile.max_json_string_utf8_bytes,
    { choose: true, chapterId: scenario.chapter.chapter.chapter_id, revisions: other });
  const taken = await takeStoredSession(journal, SESSION, `${OWNER}:${PROJECT}:${SESSION}:`, other);
  journal.close();

  expect({ chosen, taken, stored: await stored() }).toEqual({ chosen: undefined,
    taken: { next: undefined, chapterId: undefined }, stored: { texts: [["closed", "Base!?"]], marks: scanned(CLOSED), seen: [CLOSED] } });
});
