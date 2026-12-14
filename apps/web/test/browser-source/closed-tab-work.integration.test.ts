import { afterEach, expect, it } from "vitest";
import { openEditorWorkspace } from "../../src/editor-session.ts";
import { releaseEditorSession } from "../../src/editor-session-lock.ts";
import { submitOnePendingAuthorEdit } from "../../src/author-edit-submission.ts";
import { appendAuthorEdit } from "../../src/local-edit-journal.ts";
import { readLocalRecovery } from "../../src/local-edit-recovery.ts";
import { FIRST_APPEND_EDIT, SECOND_APPEND_EDIT } from "./local-edit-journal-append-fixture.ts";
import {
  OWNER, PROJECT, SESSION, closeTrackedDatabases, createBrowserScenario, deleteJournal, jsonResponse,
  requireEditorReady, trackDatabase,
} from "./scenario.ts";

// Issue 2261: a tab closes with open work in the Local Edit Journal, and a new tab opens the Project.
const ACTIVE_KEY = `active_session:${OWNER}:${PROJECT}`;
const P = `/api/v1/projects/${PROJECT}`;
const SESSION_READ = `GET ${P}/editor-sessions/${SESSION}`;
const SESSION_CREATE = `POST ${P}/editor-sessions`;
const CHALLENGE = `POST ${P}/anti-forgery-challenges`;
const AUTHOR_EDIT = `POST ${P}/manuscript/author-edits`;
const NEW_SESSION = "018f0000-0000-7001-8000-0000000000f1";

const databases = new Set<IDBDatabase>();
const scenario = createBrowserScenario();

afterEach(async () => {
  closeTrackedDatabases(databases);
  sessionStorage.removeItem(ACTIVE_KEY);
  releaseEditorSession(NEW_SESSION);
  await deleteJournal(scenario.journalName);
});

/**
 * A fake Server that serves only the `allowed` requests of a test and records each request. A request that is not
 * allowed throws, and the test compares the list of requests. An Author Edit gets no answer.
 */
function fakeServer(allowed: readonly string[]) {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    requests.push(name);
    if (!allowed.includes(name)) throw new Error(`unexpected request: ${name}`);
    if (name === SESSION_READ) {
      return jsonResponse({ ...scenario.session, schema_id: "storyos.query.editor-session.response.v2" });
    }
    if (name === SESSION_CREATE) {
      return jsonResponse({ ...scenario.session,
        editor_session: { ...scenario.session.editor_session, editor_session_id: NEW_SESSION } });
    }
    if (name === CHALLENGE) {
      return jsonResponse({ nonce: "b".repeat(64), expires_at: new Date(Date.now() + 60_000).toISOString(),
        limit_profile_revision: scenario.profile.limit_profile_revision });
    }
    return new Promise<Response>(() => {});
  };
  return { fetchImpl, requests };
}

/** Opens the editor of the Project. A null `active` is a tab with no Editor Session in its session storage. */
async function open(server: ReturnType<typeof fakeServer>, active: string | null) {
  if (active === null) sessionStorage.removeItem(ACTIVE_KEY);
  else sessionStorage.setItem(ACTIVE_KEY, active);
  const state = await openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
    chapter: scenario.chapter, profile: scenario.profile, fetchImpl: server.fetchImpl });
  requireEditorReady(state);
  trackDatabase(state.database, databases);
  return state;
}

/**
 * Leaves the partition of `SESSION` as a tab that closed with the text "Base!?": two records, and with `frozen`, a
 * group of the first record that went out with no answer before the second record. It gives the partition id.
 */
async function closedTab({ frozen = false }: { frozen?: boolean } = {}) {
  await deleteJournal(scenario.journalName);
  const server = fakeServer([SESSION_READ, CHALLENGE, AUTHOR_EDIT]);
  const state = await open(server, SESSION);
  await appendAuthorEdit(state, FIRST_APPEND_EDIT);
  if (frozen) {
    void submitOnePendingAuthorEdit({ workspace: state, baseUrl: location.origin, fetchImpl: server.fetchImpl })
      .catch(() => undefined);
    await expect.poll(() => server.requests.includes(AUTHOR_EDIT)).toBe(true);
  }
  await appendAuthorEdit(state, SECOND_APPEND_EDIT);
  // The tab closes: its page ends the lock, and its session storage goes.
  state.database.close();
  databases.delete(state.database);
  releaseEditorSession(SESSION);
  sessionStorage.removeItem(ACTIVE_KEY);
  return state.partition.journal_partition_id;
}

it("shows the text of a closed tab with a frozen group and a later record in local recovery, and sends none of it",
  async () => {
    const partition = await closedTab({ frozen: true });
    const server = fakeServer([CHALLENGE, SESSION_CREATE]);

    const state = await open(server, null);

    expect({ session: state.session.editor_session.editor_session_id, requests: server.requests,
      recovery: await readLocalRecovery(state) }).toEqual({ session: NEW_SESSION,
      requests: [CHALLENGE, SESSION_CREATE], recovery: [{ format_version: 1,
        disposition: "retained_from_earlier_journal", project_scope: scenario.project.project_scope,
        journal_partition_id: partition, text: "Base!?" }] });
  });
