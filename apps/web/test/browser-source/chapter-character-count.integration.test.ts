import { expect, it } from "vitest";

import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import statisticsFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-statistics.json";
import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import {
  CHAPTER,
  OWNER,
  PROJECT,
  SESSION,
  chapterRevision,
  closeTrackedDatabases,
  createBrowserScenario,
  deleteJournal,
  emptyActivityStream,
  jsonResponse,
  trackDatabase,
} from "./scenario.ts";

const VOLUME = "018f0000-0000-7001-8000-0000001988a1";
const UNDONE_REVISION = "018f0000-0000-7001-8000-0000001988a2";
const ACTIVE_SESSION_KEY = `active_session:${OWNER}:${PROJECT}`;
const P = `/api/v1/projects/${PROJECT}`;

// The statistics read of the open. The Server statistics count 5 characters, so the count cannot come from them.
const STATISTICS_READS: Record<string, (hold: (answer: (response: Response) => void) => void) => Promise<Response>> = {
  "answers before the undo": async () => jsonResponse(statisticsFixture),
  "answers after the undo": (hold) => new Promise<Response>((resolve) => hold(resolve)),
  projection_not_ready: async () => jsonResponse({ code: "projection_not_ready" }, 503),
  unavailable: async () => jsonResponse({ code: "internal" }, 500),
};

it.each(Object.keys(STATISTICS_READS))(
  "shows the count of the shown Chapter at once after an Author Undo and after typing (statistics read: %s)",
  async (read) => {
  const scenario = createBrowserScenario();
  let undone = false;
  let statisticsReads = 0;
  let answerStatistics: ((response: Response) => void) | undefined;
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    const route = `${method} ${path}`;
    if (route === "GET /api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (route === "GET /api/v1/projects") {
      return jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-0000001988a3", owner_user_id: OWNER,
        projects: [{ project_scope: scenario.project.project_scope, title: "Project A", revision: "1",
          open: { kind: "current_chapter", current_chapter_id: CHAPTER } }] });
    }
    if (route === `GET ${P}`) return jsonResponse(scenario.project);
    if (route === `GET ${P}/chapters/${CHAPTER}`) return jsonResponse(scenario.chapter);
    if (route === `GET ${P}/manuscript/tree`) {
      return jsonResponse({ schema_id: "storyos.query.manuscript-tree.response.v1",
        correlation_id: "018f0000-0000-7001-8000-0000001988a4", project_scope: scenario.project.project_scope,
        tree_revision: "2", snapshot: { snapshot_id: "018f0000-0000-7001-8000-0000001988a5",
          project_scope: scenario.project.project_scope },
        volumes: [{ volume_id: VOLUME, title: "Volume A", order: "1",
          chapters: [{ chapter_id: CHAPTER, title: "Chapter A", order: "1" }] }] });
    }
    // The open reads the statistics one time. No later change of this test reads them again.
    if (route === `GET ${P}/manuscript/statistics` && statisticsReads === 0) {
      statisticsReads += 1;
      return STATISTICS_READS[read]!((resolve) => { answerStatistics = resolve; });
    }
    if (route === `POST ${P}/anti-forgery-challenges`) {
      return jsonResponse({ nonce: "a".repeat(64), expires_at: "2026-11-29T09:00:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1" });
    }
    if (route === `POST ${P}/editor-sessions`) return jsonResponse(scenario.session);
    if (route === `GET ${P}/editor-sessions/${SESSION}`) {
      const base = undone ? { ...scenario.session.base_snapshot, authoritative_head_revision_id: UNDONE_REVISION,
        materialized_revision: chapterRevision(UNDONE_REVISION, "Ba") } : scenario.session.base_snapshot;
      return jsonResponse({ ...scenario.session, schema_id: "storyos.query.editor-session.response.v2",
        base_snapshot: base, author_undo_frontier_sequence: undone ? "0" : "1" });
    }
    if (route === `GET ${P}/activity`) return emptyActivityStream();
    const scope = scenario.project.project_scope;
    if (route === `GET ${P}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (route === `GET ${P}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    if (route === `GET ${P}/chapters/${CHAPTER}/open-proposals`) {
      return jsonResponse({ schema_id: "storyos.query.chapter-open-proposals.response.v1",
        correlation_id: "018f0000-0000-7001-8000-0000001988a6", project_scope: scope, chapter_id: CHAPTER,
        completeness: "complete", proposals: [] });
    }
    // The Author Edit of the typing waits, so the count cannot come from a save.
    if (route === `POST ${P}/manuscript/author-edits`) return new Promise<Response>(() => {});
    if (route === `POST ${P}/author-actions/undo`) {
      undone = true;
      return jsonResponse({ ...structuredClone(undoFixture),
        project: { ...undoFixture.project, open: { kind: "current_chapter", current_chapter_id: CHAPTER } } });
    }
    unexpected.push(route);
    throw new Error(`unexpected request: ${route}`);
  };

  const openDatabases = new Set<IDBDatabase>();
  let view: ReturnType<typeof mountStage1View> | undefined;
  await deleteJournal(scenario.journalName);
  sessionStorage.removeItem(ACTIVE_SESSION_KEY);
  try {
    document.body.innerHTML = '<main id="app"></main>';
    const loaded = await loadStoryOSWebState({ documentImpl: document,
      locationImpl: { origin: location.origin, pathname: `/projects/${PROJECT}` },
      fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
    view = mountStage1View(loaded.root, loaded);
    if (loaded.state.kind === "project-ready" && loaded.state.editor.kind === "editor-ready") {
      trackDatabase(loaded.state.editor.database, openDatabases);
      loaded.state.editor.session = { ...loaded.state.editor.session, author_undo_frontier_sequence: "1" };
    }
    const count = () => loaded.root.querySelector("[data-manuscript-statistics] > span")?.textContent;
    const surface = () => loaded.root.querySelector<HTMLElement>("[contenteditable='true']");
    await expect.poll(() => surface() !== null && statisticsReads >= 1).toBe(true);
    // The Chapter text 「Base」 has 4 characters.
    await expect.poll(count).toBe("本章 4 字");
    const outcome = () => loaded.root.querySelector("[data-manuscript-statistics]")?.getAttribute("data-statistics-outcome");
    const server = () => loaded.root.querySelector("[data-manuscript-statistics]")
      ?.getAttribute("data-statistics-chapter-characters");
    const answered = { "answers before the undo": ["ready", "5"], "answers after the undo": [null, null],
      projection_not_ready: ["projection_not_ready", null], unavailable: ["unavailable", null] }[read];
    await expect.poll(() => [outcome(), server()]).toEqual(answered);

    surface()!.focus();
    const mac = navigator.platform.includes("Mac");
    surface()!.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", metaKey: mac, ctrlKey: !mac,
      bubbles: true, cancelable: true }));
    await expect.poll(() => loaded.root.querySelector("[data-manuscript-editor]")?.textContent).toBe("Ba");
    expect(count()).toBe("本章 2 字");
    if (answerStatistics !== undefined) {
      // The statistics of the open answer after the undo with the earlier count 5. The panel takes them and keeps the
      // count of the shown Chapter.
      answerStatistics(jsonResponse(statisticsFixture));
      await expect.poll(() => [outcome(), server()]).toEqual(["ready", "5"]);
      expect(count()).toBe("本章 2 字");
    }

    focusManuscriptEnd(surface()!, window);
    await applyTrustedInput({ operation: "insert_text", text: "雨" });
    await expect.poll(() => loaded.root.querySelector("[data-manuscript-editor]")?.textContent).toBe("Ba雨");
    expect({ count: count(), unexpected }).toEqual({ count: "本章 3 字", unexpected: [] });
  } finally {
    // The unmount closes the Editor Session controller and its save timer before the databases close.
    view?.unmount();
    closeTrackedDatabases(openDatabases);
    document.body.replaceChildren();
    sessionStorage.removeItem(ACTIVE_SESSION_KEY);
    await deleteJournal(scenario.journalName);
  }
});
