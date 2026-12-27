import { afterEach, expect, it } from "vitest";
import { digestApplyAuthorEdit } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { submitOnePendingAuthorEdit } from "../../src/author-edit-submission.ts";
import { leaveEditorSession, openEditorWorkspace } from "../../src/editor-session.ts";
import { uuidV7 } from "../../src/client-identity.ts";
import { appendAuthorEdit } from "../../src/local-edit-journal.ts";
import { readLocalRecovery } from "../../src/local-edit-recovery.ts";
import { decide } from "./journal-decision-fixture.ts";
import { FIRST_APPEND_EDIT, SECOND_APPEND_EDIT } from "./local-edit-journal-append-fixture.ts";
import {
  OWNER, PROJECT, SESSION, closeTrackedDatabases, createAppliedAuthorEditResponse, createBrowserScenario,
  deleteJournal, jsonResponse, requestHeaders, requestResult, requireEditorReady, requireRequestBody, trackDatabase,
} from "./scenario.ts";

// ADR 0166: the browser stores the name of one Editor Session. The text of each other partition of the Journal goes into
// the recovery list.
const ACTIVE_KEY = `active_session:${OWNER}:${PROJECT}`;
const P = `/api/v1/projects/${PROJECT}`;
const SESSION_READ = `GET ${P}/editor-sessions/${SESSION}`;
const SESSION_CREATE = `POST ${P}/editor-sessions`;
const AUTHOR_EDIT = `POST ${P}/manuscript/author-edits`;
/** The name of the Session that the open of this load created. */
const NEW_SESSION = "new";
const LATER_REVISION = "018f0000-0000-7001-8000-0000000000f3";
const PROPOSAL = "018f0000-0000-7001-8000-0000000000f6";

const databases = new Set<IDBDatabase>();
const scenario = createBrowserScenario();
const unexpected: string[] = [];
afterEach(async () => {
  expect(unexpected.splice(0)).toEqual([]);
  closeTrackedDatabases(databases);
  leaveEditorSession();
  await deleteJournal(scenario.journalName);
});

/** The answer to the read of the stored Session. */
type Read = () => Response | Promise<Response>;
const session: Read = () => jsonResponse({ ...scenario.session, schema_id: "storyos.query.editor-session.response.v2" });
const problem = (status: number, code: string): Read => () => jsonResponse({ code }, status);

/** A fake Server that records each request. Each creation makes a new Session. An Author Edit gets a conflict with a later head, or no answer. */
function fakeServer({ read = session, conflicts = false } = {}) {
  const requests: string[] = [];
  const created: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    requests.push(name);
    if (name === SESSION_READ) return read();
    if (name === SESSION_CREATE) {
      created.push(uuidV7(crypto));
      return jsonResponse({ ...scenario.session,
        editor_session: { ...scenario.session.editor_session, editor_session_id: created.at(-1) },
        base_snapshot: { ...scenario.session.base_snapshot, snapshot_id: uuidV7(crypto) } });
    }
    if (name !== AUTHOR_EDIT) {
      unexpected.push(name);
      throw new Error(`unexpected request: ${name}`);
    }
    if (!conflicts) return new Promise<Response>(() => {});
    const request = requireRequestBody(init);
    const applied = createAppliedAuthorEditResponse({ request, commandDigest: await digestApplyAuthorEdit(request as never),
      idempotencyKey: requestHeaders(init).get("idempotency-key")! });
    return jsonResponse({ ...applied, effect: { kind: "conflicted", reason: "stale_authoritative_head",
      current_authoritative_revision_id: LATER_REVISION }, receipt: { ...applied.receipt, result: "conflicted",
      prior_heads: [LATER_REVISION], resulting_heads: [LATER_REVISION], proposal_revision_ids: [],
      authoritative_revision_ids: [], authoritative_commit_ids: [], author_action_sequence: null } });
  };
  /** The name of a Session: `NEW_SESSION` for the last created one. */
  const named = (id: string | null) => id !== null && id === created.at(-1) ? NEW_SESSION : id;
  return { fetchImpl, requests, named };
}

/** Opens the editor of the Project in a browser that stores the name `active`, or no name with `null`. */
async function open(server: ReturnType<typeof fakeServer>, active: string | null) {
  if (active === null) localStorage.removeItem(ACTIVE_KEY);
  else localStorage.setItem(ACTIVE_KEY, active);
  const state = await openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
    chapter: scenario.chapter, profile: scenario.profile, fetchImpl: server.fetchImpl });
  if ("database" in state) trackDatabase(state.database, databases);
  return state;
}

type Work = "nothing" | "records" | "sent" | "frozen" | "conflicted" | "decision";

/**
 * Leaves the partition of `SESSION` as a page that closed. "records" has the records "Base!" and "Base!?" with no group.
 * "frozen" has a group of "Base!" that went out with no answer and a record "Base!?" that follows it, also when the
 * Server applied it. "sent" has that group with no later record. "conflicted" has a group of "Base!" with that answer.
 * "decision" has only an Acceptance with no answer, and no record.
 */
async function leaveWork(work: Work) {
  const server = fakeServer({ conflicts: work === "conflicted" });
  const state = await open(server, SESSION);
  requireEditorReady(state);
  if (work === "decision") await decide(state, 1, PROPOSAL, "unsettled");
  else if (work !== "nothing") await appendAuthorEdit(state, FIRST_APPEND_EDIT);
  const submit = () => submitOnePendingAuthorEdit({ workspace: state, baseUrl: location.origin,
    fetchImpl: server.fetchImpl });
  if (work === "conflicted") await submit();
  if (work === "frozen" || work === "sent") {
    void submit().catch(() => undefined);
    await expect.poll(() => server.requests.includes(AUTHOR_EDIT)).toBe(true);
  }
  if (work === "records" || work === "frozen") await appendAuthorEdit(state, SECOND_APPEND_EDIT);
  closeTrackedDatabases(databases);
  leaveEditorSession();
}

/** Opens the page, then closes it. It gives the Session, the text of the editor, the requests, and the recovery list. */
async function load(active: string | null, read?: Read) {
  const server = fakeServer(read === undefined ? {} : { read });
  const state = await open(server, active);
  const editor = state.kind === "editor-ready" ? { session: server.named(state.session.editor_session.editor_session_id),
    body: state.openedProjection.body, recovery: (await readLocalRecovery(state)).map(({ text }) => text) } : undefined;
  closeTrackedDatabases(databases);
  leaveEditorSession();
  return { editor, requests: server.requests, stored: server.named(localStorage.getItem(ACTIVE_KEY)) };
}
/** The page has a new Session with the saved text, and the list has `recovery`. */
const fresh = (recovery: string[], requests: string[]) => ({ editor: { session: NEW_SESSION, body: "Base", recovery },
  requests, stored: NEW_SESSION });

it.each([["records", ["Base!?"]], ["frozen", ["Base!?"]], ["sent", ["Base!"]], ["conflicted", ["Base!"]],
  ["decision", []], ["nothing", []]] as const)(
  "puts the text of a partition with %s into the list one time at the first open with no stored name", async (work, texts) => {
    await leaveWork(work);
    expect([await load(null), await load(null)])
      .toEqual([fresh([...texts], [SESSION_CREATE]), fresh([...texts], [SESSION_CREATE])]);
  });

it.each([
  ["the Server does not have it", "records", problem(404, "resource_unavailable"), "Base!?"],
  ["the Server does not have it, with a save with no answer", "frozen", problem(404, "resource_unavailable"), "Base!?"],
  ["its answer has another Project", "records", () => jsonResponse({ ...scenario.session,
    schema_id: "storyos.query.editor-session.response.v2",
    project_scope: { ...scenario.project.project_scope, project_id: PROPOSAL } }), "Base!?"],
] as const)("puts the text of the stored Session into the list and opens a new one when %s", async (_name, work, read, text) => {
  await leaveWork(work);
  const first = await load(SESSION, read);
  expect({ ...first, requests: first.requests.at(-1) }).toEqual({ ...fresh([text], []), requests: SESSION_CREATE });
});

it.each([["the Server is unavailable", problem(503, "service_unavailable")],
  ["the request fails", () => { throw new TypeError("Failed to fetch"); }],
  ["a proxy answers 404 with a page", () => new Response("<html></html>", { status: 404 })],
  ["the Server answers 409", problem(409, "idempotency_binding_conflict")]] as const)(
  "keeps the stored Session and its text for the next open when %s", async (_name, read) => {
    await leaveWork("records");
    const failed = await load(SESSION, read);
    expect({ failed: [failed.editor, failed.stored, failed.requests.includes(SESSION_CREATE)], next: await load(SESSION) })
      .toEqual({ failed: [undefined, SESSION, false],
        next: { editor: { session: SESSION, body: "Base!?", recovery: [] }, requests: [SESSION_READ], stored: SESSION } });
  });

it("keeps a partition whose rows the client cannot read, with no mark and no row in the list", async () => {
  await leaveWork("records");
  const database = await requestResult(indexedDB.open(scenario.journalName)) as IDBDatabase;
  const transaction = database.transaction("payload_chains", "readwrite");
  // With no payload chain, the client cannot read the text of a record.
  transaction.objectStore("payload_chains").clear();
  await new Promise((done) => { transaction.oncomplete = done; });
  const marks = async () => (await requestResult(database.transaction("metadata").objectStore("metadata").getAllKeys()))
    .filter((key) => /^(partition_closed|local_retained_recovery):/.test(String(key)));

  // A Session that never opens stays, so that nothing hides its text.
  const stopped = await load(SESSION, problem(404, "resource_unavailable"));
  const passed = await load(null);
  const kept = await marks();
  database.close();
  expect({ stopped: [stopped.editor, stopped.stored], passed, kept }).toEqual({ stopped: [undefined, SESSION],
    passed: fresh([], [SESSION_CREATE]), kept: [] });
});
