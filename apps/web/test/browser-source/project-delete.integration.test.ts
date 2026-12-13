import { afterEach, expect, it } from "vitest";

import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { ACTIVITY_STOPPED_MESSAGE } from "../../src/project-activity-status.tsx";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { beginTreeAction } from "../support/inline-chapter-creation.ts";
import { challenge } from "./historical-acknowledgement-fixture.ts";
import {
  CHAPTER, OWNER, PROJECT, SESSION, closeTrackedDatabases, createBrowserScenario, deleteJournal, emptyActivityStream,
  jsonResponse, trackDatabase,
} from "./scenario.ts";

// #2225: the author deletes a Project from the home page after one confirmation, the browser removes its copies of the
// Project, and another tab of a deleted Project shows 此项目已删除 (ADR 0120).

const FIRST = "018f0000-0000-7001-8000-000000222511";
const SECOND = "018f0000-0000-7001-8000-000000222512";
const OLD = "018f0000-0000-7001-8000-000000222513";
const CREATED = "018f0000-0000-7001-8000-000000222514";
const OTHER_OWNER = "018f0000-0000-7001-8000-000000000101";
const QUESTION = (title: string) => `永久删除《${title}》？正文、对话、记忆和导出都会删除，无法恢复。`;
const NOT_FOUND = { schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." };

const journal = (owner: string, project: string) => `storyos-local-edit-journal:${owner}:${project}`;
const copyKeys = (project: string) => ["active_session", "prose_request", "run_control", "selection_references"]
  .map((name) => `${name}:${OWNER}:${project}`);

/** Gives `project` a Journal and a value in each storage key of its copies. */
async function storeCopies(owner: string, project: string) {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(journal(owner, project));
    request.onsuccess = () => { request.result.close(); resolve(); };
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
  });
  for (const key of copyKeys(project)) sessionStorage.setItem(key, "kept");
  localStorage.setItem(`reasoning_effort:${OWNER}:${project}`, "high");
}

/** The Projects of this browser that have a Journal, and the Projects whose storage keys have a value. */
async function copies() {
  const journals = (await indexedDB.databases()).flatMap(({ name }) => name === undefined ? [] : [name]).sort();
  const stored = [FIRST, SECOND, OLD].filter((project) =>
    copyKeys(project).some((key) => sessionStorage.getItem(key) !== null)
    || localStorage.getItem(`reasoning_effort:${OWNER}:${project}`) !== null);
  return { journals, stored };
}

afterEach(async () => {
  for (const unmount of unmounts.splice(0)) unmount();
  closeTrackedDatabases(openDatabases);
  document.body.replaceChildren();
  sessionStorage.clear();
  localStorage.clear();
  for (const { name } of await indexedDB.databases()) if (name !== undefined) await deleteJournal(name);
});

type Row = { id: string; title: string; revision: number; archived: boolean };
type DeleteAnswer = "applied" | "stale" | "lost";

/**
 * A fake Server for the home page. `lists` gives the Projects of each list read in order; the last one repeats. A
 * `lost` delete applies, and its response does not reach the page; a later delete of that Project gets 404.
 */
function homeServer(projects: Row[], { answer = "applied", lists }: { answer?: DeleteAnswer; lists?: string[][] } = {}) {
  const deletes: { project: string; key: string | null; expected: string }[] = [];
  const unexpected: string[] = [];
  let reads = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    if (method === "GET" && path === "/api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (method === "GET" && path === "/api/v1/projects") {
      const named = lists?.[Math.min(reads, lists.length - 1)];
      reads += 1;
      const rows = named === undefined ? projects : named.map((id) => ({ id, title: id, revision: 1, archived: false }));
      return jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000222515", owner_user_id: OWNER,
        projects: rows.map((row) => ({ project_scope: { owner_user_id: OWNER, project_id: row.id }, title: row.title,
          revision: String(row.revision), open: { kind: "empty" }, archived: row.archived })) });
    }
    const index = projects.findIndex((each) => path.startsWith(`/api/v1/projects/${each.id}`));
    const project = projects[index];
    if (method === "DELETE") {
      const input = (JSON.parse(String(init?.body)) as { delete_project_input: { expected_project_revision: string } })
        .delete_project_input;
      deletes.push({ project: path.split("/").at(-1) ?? "", key: new Headers(init?.headers).get("idempotency-key"),
        expected: input.expected_project_revision });
      if (project === undefined) return jsonResponse(NOT_FOUND, 404);
    }
    if (project !== undefined && method === "POST" && path === `/api/v1/projects/${project.id}/anti-forgery-challenges`) {
      return jsonResponse(challenge());
    }
    if (project !== undefined && method === "DELETE" && path === `/api/v1/projects/${project.id}`) {
      const body = JSON.parse(String(init?.body)) as { delete_project_input: { expected_project_revision: string;
        correlation_id: string } };
      const input = body.delete_project_input;
      const scope = { owner_user_id: OWNER, project_id: project.id };
      const response = (effect: unknown) => jsonResponse({ schema_id: "storyos.command.delete-project.response.v1",
        correlation_id: input.correlation_id, project_scope: scope, effect });
      if (answer === "stale") {
        project.revision += 1;
        return response({ kind: "conflicted", reason: "stale_project_revision" });
      }
      projects.splice(index, 1);
      if (answer === "lost") throw new TypeError("simulated lost response");
      return response({ kind: "deleted" });
    }
    unexpected.push(`${method} ${path}`);
    throw new Error(`unexpected request: ${method} ${path}`);
  };
  return { fetchImpl, deletes, unexpected, reads: () => reads };
}

async function mountHomePage(fetchImpl: typeof fetch) {
  document.body.innerHTML = '<main id="app"></main>';
  const loaded = await loadStoryOSWebState({ documentImpl: document,
    locationImpl: { origin: location.origin, pathname: "/" }, fetchImpl, cryptoImpl: crypto });
  const view = mountStage1View(loaded.root, loaded);
  unmounts.push(() => view.unmount());
  const root = loaded.root;
  const page = () => ({
    listed: [...root.querySelectorAll(".home-page > ul.project-list button[data-project-id]")]
      .map((title) => title.textContent),
    archived: [...root.querySelectorAll(".archived-projects [data-archived-project-id]")]
      .map((title) => title.textContent),
    question: root.querySelector("[data-project-delete-confirm] p")?.textContent,
  });
  const dialog = () => ({
    labels: [...root.querySelectorAll("[data-project-delete-confirm] button")].map((button) => button.textContent),
    focused: document.activeElement?.textContent,
  });
  const fromMenu = async (id: string) => {
    await beginTreeAction(root, `div[data-project-id="${id}"]`, "[data-delete-project]");
    const button = root.querySelector<HTMLButtonElement>(`div[data-project-id="${id}"] [data-delete-project]`)!;
    const label = button.textContent;
    button.click();
    return label;
  };
  const click = (selector: string) => { root.querySelector<HTMLButtonElement>(selector)!.click(); };
  return { root, page, dialog, fromMenu, click };
}

it("deletes a listed and an archived Project after one confirmation each, and removes only their copies", async () => {
  const server = homeServer([
    { id: FIRST, title: "First Novel", revision: 1, archived: false },
    { id: SECOND, title: "Second Novel", revision: 2, archived: false },
    { id: OLD, title: "Old Novel", revision: 3, archived: true },
  ]);
  for (const project of [FIRST, SECOND, OLD]) await storeCopies(OWNER, project);
  const { root, page, dialog, fromMenu, click } = await mountHomePage(server.fetchImpl);
  await expect.poll(page).toEqual({ listed: ["First Novel", "Second Novel"], archived: ["Old Novel"],
    question: undefined });

  const menuLabel = await fromMenu(FIRST);
  await expect.poll(page).toMatchObject({ question: QUESTION("First Novel") });
  const shownDialog = dialog();
  click("[data-project-delete-cancel]");
  await expect.poll(page).toMatchObject({ question: undefined });
  const afterCancel = server.deletes.length;

  await fromMenu(FIRST);
  click("[data-project-delete-permanently]");
  await expect.poll(page).toEqual({ listed: ["Second Novel"], archived: ["Old Novel"], question: undefined });

  root.querySelector<HTMLElement>(".archived-projects summary")!.click();
  const archivedButton = root.querySelector(`[data-archived-project-id="${OLD}"]`)!.parentElement!
    .querySelector<HTMLButtonElement>("[data-delete-project]")!;
  const archivedLabel = archivedButton.textContent;
  archivedButton.click();
  await expect.poll(page).toMatchObject({ question: QUESTION("Old Novel") });
  click("[data-project-delete-permanently]");
  await expect.poll(page).toEqual({ listed: ["Second Novel"], archived: [], question: undefined });

  await expect.poll(copies).toEqual({ journals: [journal(OWNER, SECOND)], stored: [SECOND] });
  expect({ menuLabel, archivedLabel, shownDialog, afterCancel, deletes: server.deletes.map(({ key: _, ...rest }) => rest),
    unexpected: server.unexpected }).toEqual({
    menuLabel: "删除",
    archivedLabel: "删除",
    shownDialog: { labels: ["取消", "永久删除"], focused: "取消" },
    afterCancel: 0,
    deletes: [{ project: FIRST, expected: "1" }, { project: OLD, expected: "3" }],
    unexpected: [],
  });
});

it("reads the 404 of the retry after a lost delete response as deleted", async () => {
  const server = homeServer([{ id: FIRST, title: "First Novel", revision: 1, archived: false }], { answer: "lost" });
  await storeCopies(OWNER, FIRST);
  const { page, fromMenu, click } = await mountHomePage(server.fetchImpl);
  await expect.poll(page).toMatchObject({ listed: ["First Novel"] });
  await fromMenu(FIRST);
  click("[data-project-delete-permanently]");
  await expect.poll(page).toEqual({ listed: [], archived: [], question: undefined });
  await expect.poll(copies).toEqual({ journals: [], stored: [] });
  const [first, retry] = server.deletes;
  expect({ count: server.deletes.length, sameKey: first?.key === retry?.key }).toEqual({ count: 2, sameKey: true });
});

it("deletes nothing and shows the newer revision when the revision is stale", async () => {
  const server = homeServer([{ id: FIRST, title: "First Novel", revision: 1, archived: false }], { answer: "stale" });
  await storeCopies(OWNER, FIRST);
  const { root, page, fromMenu, click } = await mountHomePage(server.fetchImpl);
  await expect.poll(page).toMatchObject({ listed: ["First Novel"] });
  await fromMenu(FIRST);
  click("[data-project-delete-permanently]");
  const revision = () => root.querySelector(`button[data-project-id="${FIRST}"]`)?.getAttribute("data-revision");
  await expect.poll(revision).toBe("2");
  expect({ page: page(), copies: await copies() }).toEqual({
    page: { listed: ["First Novel"], archived: [], question: undefined },
    copies: { journals: [journal(OWNER, FIRST)], stored: [FIRST] },
  });
});

it("removes at load only the Journal of a Project of the owner that two list reads do not name", async () => {
  // OLD was deleted in another browser. CREATED is new: the first read misses it, and the second read names it.
  const server = homeServer([], { lists: [[FIRST], [FIRST, CREATED]] });
  for (const project of [FIRST, OLD, CREATED]) await storeCopies(OWNER, project);
  await storeCopies(OTHER_OWNER, OLD);
  const { page } = await mountHomePage(server.fetchImpl);
  await expect.poll(page).toMatchObject({ listed: [FIRST] });
  await expect.poll(copies).toEqual({
    journals: [journal(OTHER_OWNER, OLD), journal(OWNER, FIRST), journal(OWNER, CREATED)].sort(),
    stored: [FIRST],
  });
  expect({ reads: server.reads(), unexpected: server.unexpected }).toEqual({ reads: 2, unexpected: [] });
});

const openDatabases = new Set<IDBDatabase>();
const unmounts: (() => void)[] = [];

/**
 * A fake Server of one open Project. `activity` answers the Activity reads. The list read of the open names the Project,
 * and `listed` says whether a later list read names it.
 */
function workspaceServer({ activity, listed }: { activity: () => Response; listed: boolean }) {
  const scenario = createBrowserScenario();
  const scope = scenario.project.project_scope;
  let reads = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path === "/api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (path === "/api/v1/projects") {
      return jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000222516", owner_user_id: OWNER,
        projects: reads++ === 0 || listed ? [{ project_scope: scope, title: "Project A", revision: "1", archived: false,
          open: scenario.project.project.open }] : [] });
    }
    if (path === `/api/v1/projects/${PROJECT}`) return jsonResponse(scenario.project);
    if (path === `/api/v1/projects/${PROJECT}/chapters/${CHAPTER}`) return jsonResponse(scenario.chapter);
    if (path === `/api/v1/projects/${PROJECT}/manuscript/tree`) {
      return jsonResponse({ schema_id: "storyos.query.manuscript-tree.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000222517", project_scope: scope, tree_revision: "1",
        snapshot: { snapshot_id: "018f0000-0000-7001-8000-000000222518", project_scope: scope },
        volumes: [{ volume_id: "018f0000-0000-7001-8000-000000222519", title: "Volume A", order: "1",
          chapters: [{ chapter_id: CHAPTER, title: "Chapter A", order: "1" }] }] });
    }
    if (path.endsWith("/anti-forgery-challenges")) return jsonResponse(challenge());
    if (path.endsWith("/editor-sessions")) return jsonResponse(scenario.session);
    if (path.endsWith(`/editor-sessions/${SESSION}`)) {
      return jsonResponse({ ...scenario.session, schema_id: "storyos.query.editor-session.response.v2" });
    }
    if (path.endsWith("/activity") && (init?.method ?? "GET") === "GET") return activity();
    return jsonResponse(NOT_FOUND, 404);
  };
  return { scenario, fetchImpl };
}

async function openWorkspace(server: ReturnType<typeof workspaceServer>) {
  await deleteJournal(server.scenario.journalName);
  document.body.innerHTML = '<main id="app"></main>';
  const loaded = await loadStoryOSWebState({ documentImpl: document,
    locationImpl: { origin: location.origin, pathname: `/projects/${PROJECT}` },
    fetchImpl: server.fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
  const view = mountStage1View(loaded.root, loaded);
  unmounts.push(() => view.unmount());
  if (loaded.state.kind === "project-ready" && loaded.state.editor.kind === "editor-ready") {
    trackDatabase(loaded.state.editor.database, openDatabases);
  }
  // A 404 of the first Activity read can replace the workspace before the test sees the manuscript tree.
  await expect.poll(() => loaded.root.querySelector('nav[aria-label="稿件目录"], [data-project-deleted]')).not.toBeNull();
  const root = loaded.root;
  return () => ({
    state: root.dataset.bootState,
    heading: root.querySelector('[data-project-deleted] h1')?.textContent,
    link: root.querySelector('[data-project-deleted] a')?.getAttribute("href"),
    stopped: root.textContent?.includes(ACTIVITY_STOPPED_MESSAGE) ?? false,
  });
}

it("shows 此项目已删除 and closes the Journal when another tab of this browser deletes the Project", async () => {
  const shown = await openWorkspace(workspaceServer({ activity: emptyActivityStream, listed: true }));
  sessionStorage.setItem(`prose_request:${OWNER}:${PROJECT}`, "kept");
  // The delete of another tab succeeds only after this tab closes its connection.
  await deleteJournal(createBrowserScenario().journalName);
  await expect.poll(shown).toEqual({ state: "project-deleted", heading: "此项目已删除", link: "/", stopped: false });
  expect(sessionStorage.getItem(`prose_request:${OWNER}:${PROJECT}`)).toBeNull();
});

it("after a 404 of the Activity stream, shows 此项目已删除 when the list does not name the Project", async () => {
  const shown = await openWorkspace(workspaceServer({ activity: () => jsonResponse(NOT_FOUND, 404), listed: false }));
  await expect.poll(shown).toEqual({ state: "project-deleted", heading: "此项目已删除", link: "/", stopped: false });
});

it("after a 404 of the Activity stream, stays read-only when the list still names the Project", async () => {
  const shown = await openWorkspace(workspaceServer({ activity: () => jsonResponse(NOT_FOUND, 404), listed: true }));
  await expect.poll(shown).toEqual({ state: "project-ready", heading: undefined, link: undefined, stopped: true });
});
