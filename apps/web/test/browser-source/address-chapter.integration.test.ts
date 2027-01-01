import { afterEach, expect, it } from "vitest";

import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import statisticsFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-statistics.json";
import openProposalsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-chapter-open-proposals.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import setCurrentChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/set-current-chapter.json";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "../../src/historical-acknowledgement.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { conversationAnswer } from "../support/conversation-answer.ts";
import { historicalProblem } from "./historical-acknowledgement-fixture.ts";
import {
  CHAPTER, OWNER, PROJECT, SESSION, chapterRevision, closeTrackedDatabases, createBrowserScenario, deleteJournal,
  emptyActivityStream, jsonResponse, noConversations, trackDatabase,
} from "./scenario.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// The workspace address `/projects/{project_id}?chapter={chapter_id}` (ADR 0094, S7-D2c).
const CHAPTER_B = "018f0000-0000-7001-8000-000000000803";
const REVISION_B = "018f0000-0000-7001-8000-000000000805";
const VOLUME = "018f0000-0000-7001-8000-000000000815";
// A Chapter of another Project: the manuscript tree of this Project does not have it.
const FOREIGN_CHAPTER = "018f0000-0000-7001-8000-000000000890";
const CONVERSATION = "018f0000-0000-7001-8000-000000000891";
const RUN = "018f0000-0000-7001-8000-000000000892";
const DECISION = "018f0000-0000-7001-8000-000000000893";
const ANSWER = "Answer in Chapter B.";
// The Snapshot of Chapter B that `set-current-chapter.json` gives, and the SHA-256 of its empty body.
const SNAPSHOT_B = "018f0000-0000-7001-8000-000000000925";
const EMPTY_BODY_DIGEST = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const NOT_FOUND = "找不到这个章节。";
const P = `/api/v1/projects/${PROJECT}`;
const CURRENT_CHAPTER_PATH = `${P}/current-chapter`;

interface ServerSetup {
  /** True: `setCurrentChapter` makes Chapter B current. Else the Server refuses it with the historical acknowledgement problem. */
  switches?: boolean;
  /** True: the Project has no Chapter. */
  empty?: boolean;
}

/**
 * A fake Server with Chapter A (current) and Chapter B in one Volume, and Conversation C with one Run on Chapter B.
 * It records each other request and throws.
 */
function fakeServer({ switches = false, empty = false }:
  ServerSetup) {
  const scenario = createBrowserScenario();
  const scope = scenario.project.project_scope;
  let current = CHAPTER;
  const open = () => empty ? { kind: "empty" as const } : { kind: "current_chapter" as const, current_chapter_id: current };
  const session = () => current === CHAPTER ? { ...scenario.session } : { ...scenario.session,
    base_snapshot: { ...scenario.session.base_snapshot, snapshot_id: SNAPSHOT_B, chapter_id: CHAPTER_B,
      authoritative_head_revision_id: REVISION_B, target_refs: [`manuscript:${CHAPTER_B}`],
      materialized_revision: chapterRevision(REVISION_B, ""),
      materialized_payload_digest: { ...scenario.session.base_snapshot.materialized_payload_digest,
        value_hex_lowercase: EMPTY_BODY_DIGEST } } };
  const requests: string[] = [];
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    requests.push(name);
    if (name === "GET /api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (name === "GET /api/v1/projects") {
      return jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000013", owner_user_id: OWNER,
        projects: [{ project_scope: scope, title: "Project A", revision: "1", open: open() }] });
    }
    if (name === `GET ${P}`) {
      return jsonResponse({ ...scenario.project, project: { ...scenario.project.project, open: open() } });
    }
    if (name === `GET ${P}/chapters/${CHAPTER}`) return jsonResponse(scenario.chapter);
    if (name === `GET ${P}/chapters/${CHAPTER_B}`) {
      return jsonResponse({ ...scenario.chapter, chapter: { chapter_id: CHAPTER_B, title: "Chapter B",
        current_revision: chapterRevision(REVISION_B, "") } });
    }
    if (name === `GET ${P}/manuscript/tree`) {
      return jsonResponse({ schema_id: "storyos.query.manuscript-tree.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000014", project_scope: scenario.project.project_scope,
        tree_revision: "3", snapshot: { snapshot_id: "018f0000-0000-7001-8000-000000000032",
          project_scope: scenario.project.project_scope },
        volumes: empty ? [] : [{ volume_id: VOLUME, title: "Volume A", order: "1", chapters: [
          { chapter_id: CHAPTER, title: "Chapter A", order: "1" },
          { chapter_id: CHAPTER_B, title: "Chapter B", order: "2" },
        ] }] });
    }
    if (name === `POST ${P}/editor-sessions`) return jsonResponse(session());
    if (name === `GET ${P}/editor-sessions/${SESSION}`) {
      return jsonResponse({ ...session(), schema_id: "storyos.query.editor-session.response.v2" });
    }
    if (name === `GET ${P}/activity`) return emptyActivityStream();
    if (name === `PUT ${CURRENT_CHAPTER_PATH}`) {
      if (switches) {
        current = CHAPTER_B;
        return jsonResponse(setCurrentChapterFixture);
      }
      return historicalProblem("The original Set Current Chapter acknowledgement cannot be recovered.");
    }
    if (name === `GET ${P}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (name === `GET ${P}/conversations/${CONVERSATION}`) {
      return jsonResponse(conversationAnswer(scope, [{ message: "Help with this passage.", chapterId: CHAPTER_B,
        read: { ...agentRunFixture, project_scope: scope, run_id: RUN, conversation_id: CONVERSATION, status: "completed",
          results: [{ kind: "answer", decision_id: DECISION, text: ANSWER }], decision: { kind: "advisory",
            decision_id: DECISION, selected: true, text: ANSWER, continuation: { kind: "absent" } } } }]));
    }
    if (name === `GET ${P}/conversations`) return jsonResponse(noConversations(scope));
    if (name === `GET ${P}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    if (name === `GET ${P}/manuscript/statistics`) return jsonResponse({ ...statisticsFixture, project_scope: scope,
      current_chapter: { ...statisticsFixture.current_chapter, chapter_id: current } });
    const list = [CHAPTER, CHAPTER_B].find((chapterId) => name === `GET ${P}/chapters/${chapterId}/open-proposals`);
    if (list !== undefined) return jsonResponse({ ...openProposalsFixture, project_scope: scope, chapter_id: list, proposals: [] });
    unexpected.push(name);
    throw new TypeError(`unexpected request ${name}`);
  };
  return { scenario, requests, unexpected, fetchImpl };
}

const openDatabases = new Set<IDBDatabase>();
const unmounts: (() => void)[] = [];
const servers: { unexpected: string[] }[] = [];
const startAddress = location.href;

/** Opens the workspace at the address with the query `search`, and waits for the manuscript tree. */
async function openWorkspace(search: string, setup: ServerSetup = {}) {
  const server = fakeServer(setup);
  servers.push(server);
  await deleteJournal(server.scenario.journalName);
  history.replaceState(null, "", `${location.pathname}${search}`);
  document.body.innerHTML = '<main id="app"></main>';
  const loaded = await loadStoryOSWebState({ documentImpl: document,
    locationImpl: { origin: location.origin, pathname: `/projects/${PROJECT}` },
    fetchImpl: server.fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
  const view = mountStage1View(loaded.root, loaded);
  unmounts.push(() => view.unmount());
  if (loaded.state.kind === "project-ready" && loaded.state.editor.kind === "editor-ready") {
    trackDatabase(loaded.state.editor.database, openDatabases);
  }
  await expect.poll(() => loaded.root.querySelector('nav[aria-label="稿件目录"]')).not.toBeNull();
  const shown = () => ({ title: withoutNumber(loaded.root.querySelector(".editor-panel h2")?.textContent),
    alert: loaded.root.querySelector('[role="alert"]')?.textContent, search: location.search });
  const chapterSteps = () => server.requests.filter((entry) => entry.endsWith(`/chapters/${CHAPTER_B}`)
    || entry.endsWith("/current-chapter"));
  return { server, loaded, shown, chapterSteps };
}

afterEach(async () => {
  for (const unmount of unmounts.splice(0)) unmount();
  closeTrackedDatabases(openDatabases);
  document.body.replaceChildren();
  sessionStorage.clear();
  history.replaceState(null, "", startAddress);
  await deleteJournal(createBrowserScenario().journalName);
  expect(servers.splice(0).flatMap(({ unexpected }) => unexpected)).toEqual([]);
});

it("makes the Chapter of the address current and opens it", async () => {
  const { shown, chapterSteps, server } = await openWorkspace(`?chapter=${CHAPTER_B}`, { switches: true });
  await expect.poll(shown).toEqual({ title: "Chapter B", alert: undefined, search: "" });
  expect(chapterSteps()).toEqual([`GET /api/v1/projects/${PROJECT}/chapters/${CHAPTER_B}`,
    `PUT ${CURRENT_CHAPTER_PATH}`, `GET /api/v1/projects/${PROJECT}/chapters/${CHAPTER_B}`]);
  expect(server.requests.filter((entry) => entry.includes("/conversations/"))).toEqual([]);
});

it("uses the steps of a click in the manuscript tree, also when the Server refuses the Chapter change", async () => {
  const { shown, chapterSteps, server } = await openWorkspace(`?chapter=${CHAPTER_B}`);
  await expect.poll(shown).toEqual({ title: "Chapter A", alert: HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, search: "" });
  expect(chapterSteps()).toEqual([`GET /api/v1/projects/${PROJECT}/chapters/${CHAPTER_B}`,
    `PUT ${CURRENT_CHAPTER_PATH}`]);
  // The parameter does not change the Conversation of the panel.
  expect(server.requests.filter((entry) => entry.includes("/conversations/"))).toEqual([]);
});

it("sends no command for the Current Chapter", async () => {
  const { shown, chapterSteps } = await openWorkspace(`?chapter=${CHAPTER}`);
  await expect.poll(() => shown().search).toBe("");
  expect([shown(), chapterSteps()]).toEqual([{ title: "Chapter A", alert: undefined, search: "" }, []]);
});

it.each([
  ["a value that is not a UUID", "?chapter=not-a-chapter"],
  ["a Chapter of another Project", `?chapter=${FOREIGN_CHAPTER}`],
])("opens nothing for %s and shows one sentence", async (_, search) => {
  const { loaded, shown, chapterSteps } = await openWorkspace(search, {});
  await expect.poll(shown).toEqual({ title: "Chapter A", alert: NOT_FOUND, search: "" });
  expect(chapterSteps()).toEqual([]);
  // The workspace stays usable: a click in the tree still opens a Chapter.
  loaded.root.querySelector<HTMLButtonElement>(`button[data-chapter-id="${CHAPTER_B}"]`)?.click();
  await expect.poll(() => chapterSteps()[0]).toBe(`GET /api/v1/projects/${PROJECT}/chapters/${CHAPTER_B}`);
});

it("opens the Chapter and then the Conversation of the same address", async () => {
  const { shown, server } = await openWorkspace(`?conversation=${CONVERSATION}&chapter=${CHAPTER_B}`,
    { switches: true });
  const exchange = () => [...document.querySelectorAll("[data-assistant-current-run] .assistant-author-message, "
    + "[data-assistant-current-run] .assistant-result")].map((line) => line.textContent);
  await expect.poll(exchange).toEqual(["Help with this passage.", ANSWER]);
  expect(shown()).toEqual({ title: "Chapter B", alert: undefined, search: "" });
  const conversationRead = `GET /api/v1/projects/${PROJECT}/conversations/${CONVERSATION}`;
  expect(server.requests.filter((entry) => entry === conversationRead)).toEqual([conversationRead]);
  expect(server.requests.indexOf(conversationRead)).toBeGreaterThan(server.requests.indexOf(`PUT ${CURRENT_CHAPTER_PATH}`));
});

it("opens the Conversation of the address after a Chapter change that the Server refuses", async () => {
  const { shown, server } = await openWorkspace(`?conversation=${CONVERSATION}&chapter=${CHAPTER_B}`);
  const conversationRead = `GET /api/v1/projects/${PROJECT}/conversations/${CONVERSATION}`;
  await expect.poll(() => server.requests.includes(conversationRead)).toBe(true);
  expect(server.requests.indexOf(conversationRead)).toBeGreaterThan(server.requests.indexOf(`PUT ${CURRENT_CHAPTER_PATH}`));
  await expect.poll(() => shown().search).toBe("");
});

it("opens nothing for the Chapter of the address in a Project with no Chapter, and shows one sentence", async () => {
  const { loaded, server } = await openWorkspace(`?chapter=${CHAPTER_B}`, { empty: true });
  const alert = () => loaded.root.querySelector('[role="alert"]')?.textContent;
  await expect.poll(() => [alert(), location.search]).toEqual([NOT_FOUND, ""]);
  expect(server.requests.filter((entry) => entry.includes("/chapters/") || entry.endsWith("/current-chapter")))
    .toEqual([]);
});
