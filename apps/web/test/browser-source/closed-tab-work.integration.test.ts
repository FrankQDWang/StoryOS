import { afterEach, expect, it, vi } from "vitest";
import { digestApplyAuthorEdit } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { GetChapterResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { retainClosedTabWork } from "../../src/closed-tab-work.ts";
import { openEditorWorkspace } from "../../src/editor-session.ts";
import { releaseEditorSession } from "../../src/editor-session-lock.ts";
import { submitOnePendingAuthorEdit } from "../../src/author-edit-submission.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { appendAuthorEdit } from "../../src/local-edit-journal.ts";
import { readLocalRecovery } from "../../src/local-edit-recovery.ts";
import { partitionMarkKey, partitionSeenKey } from "../../src/local-recovery-record.ts";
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
let creations = 0;

const databases = new Set<IDBDatabase>();
const scenario = createBrowserScenario();
const binding = scenario.session.editor_session;
/** The Journal partition id of the Editor Session `sessionId` of this browser (`partitionFrom`). */
const partitionOf = (sessionId: string) => [OWNER, PROJECT, sessionId, binding.client_session_binding_ref,
  binding.client_session_generation, binding.client_contract_revision, binding.security_policy_revision,
  scenario.profile.limit_profile_revision].join(":");
const CLOSED = partitionOf(SESSION);

afterEach(async () => {
  vi.restoreAllMocks();
  closeTrackedDatabases(databases);
  sessionStorage.removeItem(ACTIVE_KEY);
  releaseEditorSession(SESSION);
  for (let index = 1; index <= creations; index += 1) releaseEditorSession(createdSession(index));
  creations = 0;
  await deleteJournal(scenario.journalName);
});

/** The Chapter after a save of another tab: a later Revision with a second block. */
const LATER_CHAPTER: GetChapterResponse = { ...scenario.chapter, project_activity_position: "1",
  chapter: { ...scenario.chapter.chapter, current_revision: { revision_id: LATER_REVISION, body: "Base\nLater",
    blocks: [{ manuscript_block_id: BLOCK, block_kind: "paragraph", text: "Base" },
      { manuscript_block_id: LATER_BLOCK, block_kind: "paragraph", text: "Later" }] } } };

async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * A fake Server that serves only the `allowed` requests of a test and records each request. A request that is not
 * allowed throws, and the test compares the list of requests. Each creation gives a new Editor Session and base
 * snapshot, on the Revision of `later` when the test gives it. An Author Edit gets `answer`, or no answer. The
 * conflict names the later head of another tab, as the Server records it (`author_edit/replay.rs:42-51`).
 */
function fakeServer(allowed: readonly string[], { answer, later }:
  { answer?: "conflicted"; later?: GetChapterResponse } = {}) {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    requests.push(name);
    if (!allowed.includes(name)) throw new Error(`unexpected request: ${name}`);
    if (name === SESSION_READ) {
      return jsonResponse({ ...scenario.session, schema_id: "storyos.query.editor-session.response.v2" });
    }
    if (name === SESSION_CREATE) {
      creations += 1;
      const editor_session = { ...scenario.session.editor_session, editor_session_id: createdSession(creations) };
      const base_snapshot = { ...scenario.session.base_snapshot, snapshot_id: createdSnapshot(creations) };
      const revision = later?.chapter.current_revision;
      return jsonResponse(revision === undefined ? { ...scenario.session, editor_session, base_snapshot }
        : { ...scenario.session, editor_session, base_snapshot: { ...base_snapshot,
          project_activity_position: later!.project_activity_position,
          authoritative_head_revision_id: revision.revision_id, materialized_revision: revision,
          materialized_payload_digest: { ...scenario.session.base_snapshot.materialized_payload_digest,
            value_hex_lowercase: await sha256(revision.body) } } });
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

type Closed = "nothing" | "records" | "sent" | "frozen" | "conflicted" | "decision";

/**
 * Leaves the partition of `SESSION` as a tab that closed. "records" has the records "Base!" and "Base!?" with no group.
 * "frozen" has a group of "Base!" that went out with no answer and a record "Base!?" that follows it, also when the
 * Server applied it. "sent" has that group with no later record. "conflicted" has a group of "Base!" with that answer.
 * "decision" has only an Acceptance with no answer, and no record. It gives the open state of the tab before it closed.
 */
async function closedTab(kind: Closed) {
  await deleteJournal(scenario.journalName);
  const server = fakeServer([SESSION_READ, CHALLENGE, AUTHOR_EDIT],
    kind === "conflicted" ? { answer: kind } : {});
  const state = await open(server, SESSION);
  if (kind !== "nothing" && kind !== "decision") await appendAuthorEdit(state, FIRST_APPEND_EDIT);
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

const opened = [CHALLENGE, SESSION_CREATE];

it("shows the text of a closed tab with a frozen group and a later record in local recovery, and sends none of it",
  async () => {
    const partition = await closedTab("frozen");
    const server = fakeServer([CHALLENGE, SESSION_CREATE]);

    const state = await open(server, null);

    expect({ session: state.session.editor_session.editor_session_id, requests: server.requests,
      recovery: await readLocalRecovery(state) }).toEqual({ session: NEW_SESSION,
      requests: [CHALLENGE, SESSION_CREATE], recovery: [{ format_version: 1,
        disposition: "retained_from_earlier_journal", project_scope: scenario.project.project_scope,
        journal_partition_id: partition.partition.journal_partition_id, text: "Base!?" }] });
  });

// Rows 1 to 6, 9, and 14 of the table of the pull request. A group that the Server applied with a lost answer is the
// group with no answer of this browser (row 4). The Server gets no request of the closed partition, and two more
// loads show the same one row.
it.each([
  ["records with no group", "records", true, [["closed", "Base!?"]]],
  ["a group with no answer and a record that follows it", "frozen", true, [["closed", "Base!?"]]],
  ["a group with no answer and no later record", "sent", true, [["closed", "Base!"]]],
  ["a conflicted group", "conflicted", true, [["closed", "Base!"]]],
  ["only a decision flight, which the take-over keeps for itself", "decision", true, []],
  ["no record", "nothing", true, []],
  ["records that an earlier client wrote, with no seen mark", "records", false, [["closed", "Base!?"]]],
] as const)("retains the text of a closed tab with %s one time and sends none of it", async (_name, kind, seen, texts) => {
  await closedTab(kind);
  if (!seen) {
    const database = await requestResult(indexedDB.open(scenario.journalName)) as IDBDatabase;
    const transaction = database.transaction("metadata", "readwrite");
    transaction.objectStore("metadata").delete(partitionSeenKey(CLOSED));
    await new Promise((done) => { transaction.oncomplete = done; });
    database.close();
  }
  const loads = [await newTab(), await newTab(), await newTab()];
  const shown = texts.map(([, text]) => text);
  expect({ loads, stored: await stored() }).toEqual({
    loads: [{ requests: opened, recovery: shown }, { requests: opened, recovery: shown },
      { requests: opened, recovery: shown }],
    stored: { texts, marks: texts.length === 0 ? {} : { [CLOSED]: "retained" },
      seen: [...seen ? [CLOSED] : [], ...[1, 2, 3].map((index) => partitionOf(createdSession(index)))] } });
});

// Row 8: the reload of the closed tab puts its text on the later Revision in a new Session (ADR 0107). The page leaves
// the stored Session with a mark, so a new tab retains only the unsent text of the new Session.
it("marks the partition of a stored Session whose text a catch-up copied, and a new tab does not retain it", async () => {
  await closedTab("records");
  const reload = fakeServer([SESSION_READ, CHALLENGE, SESSION_CREATE], { later: LATER_CHAPTER });
  const copied = await open(reload, SESSION, LATER_CHAPTER);
  const shown = [copied.session.editor_session.editor_session_id, copied.openedProjection.body, reload.requests];
  close(copied);

  const loads = [await newTab(LATER_CHAPTER), await newTab(LATER_CHAPTER)];

  const copy = partitionOf(NEW_SESSION);
  expect({ shown, loads, stored: await stored() }).toEqual({ shown: [NEW_SESSION, "Base!?\nLater",
    [SESSION_READ, CHALLENGE, SESSION_CREATE]],
    loads: [{ requests: opened, recovery: ["Base!?\nLater"] }, { requests: opened, recovery: ["Base!?\nLater"] }],
    stored: { texts: [[copy, "Base!?\nLater"]], marks: { [CLOSED]: "left", [copy]: "retained" },
      seen: [CLOSED, copy, partitionOf(createdSession(2)), partitionOf(createdSession(3))] } });
});

it("retains nothing of a partition whose Session another open tab has, and retains it after that tab closes",
  async () => {
    await closedTab("records");
    const release = await holdInOtherPage(SESSION);
    const held = await newTab();
    const during = await stored();
    release();

    const after = await newTab();

    expect({ held, during: [during.texts, during.marks], after, stored: [(await stored()).texts] }).toEqual({
      held: { requests: opened, recovery: [] }, during: [[], {}], after: { requests: opened, recovery: ["Base!?"] },
      stored: [[["closed", "Base!?"]]] });
  });

// Row 18: the read of the partitions throws after the retain took the lock of the closed Session. The open of a load
// ends the earlier locks of the page at its end (`releaseEarlierEditorSessions`), so the direct call shows the end of
// the lock of the retain itself.
it("ends the lock of each partition that it examined when the retain throws, and the load opens", async () => {
  await closedTab("records");
  const transaction = IDBDatabase.prototype.transaction;
  vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (this: IDBDatabase,
    ...args: Parameters<IDBDatabase["transaction"]>) {
    if (JSON.stringify(args[0]) === JSON.stringify(["partitions", "metadata"])) throw new Error("The read failed");
    return transaction.apply(this, args);
  });
  const journal = await requestResult(indexedDB.open(scenario.journalName)) as IDBDatabase;
  const thrown = await retainClosedTabWork(journal, crypto, scenario.profile.max_json_string_utf8_bytes)
    .then(() => "none", (error: Error) => error.message);
  journal.close();
  const held = (await navigator.locks.query()).held?.map((lock) => lock.name);
  const failed = await newTab();
  vi.restoreAllMocks();

  const later = await newTab();

  expect({ thrown, held, failed, later }).toEqual({ thrown: "The read failed", held: [],
    failed: { requests: opened, recovery: [] }, later: { requests: opened, recovery: ["Base!?"] } });
});

// Row 13: two loads of this page examine the partitions at the same time. The two writes have the same keys, so the
// test counts the writes of text rows.
it("retains a closed partition one time when two loads examine it at the same time", async () => {
  await closedTab("records");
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
    retainClosedTabWork(journal, crypto, scenario.profile.max_json_string_utf8_bytes)));
  for (const journal of journals) journal.close();

  vi.restoreAllMocks();

  const { texts, marks } = await stored();
  expect({ writes: writes.length, texts, marks, held: (await navigator.locks.query()).held?.map((lock) => lock.name) })
    .toEqual({ writes: 1, texts: [["closed", "Base!?"]], marks: { [CLOSED]: "retained" }, held: [] });
});

it("keeps the seen mark of a partition whose open failed after the transaction of its partition row", async () => {
  // Another page has the lock of the new Session, so the open fails after it wrote the partition row.
  const release = await holdInOtherPage(NEW_SESSION);
  try {
    sessionStorage.removeItem(ACTIVE_KEY);
    const server = fakeServer([CHALLENGE, SESSION_CREATE]);
    const state = await openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
      chapter: scenario.chapter, profile: scenario.profile, fetchImpl: server.fetchImpl });

    expect({ state: state.kind, requests: server.requests, seen: (await stored()).seen }).toEqual({
      state: "editor-read-only-recovery", requests: [CHALLENGE, SESSION_CREATE], seen: [partitionOf(NEW_SESSION)] });
  } finally {
    release();
  }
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
