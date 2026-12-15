import { afterEach, expect, it } from "vitest";

import updateProjectFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-project.json";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "../../src/historical-acknowledgement.ts";
import { treeIsFree } from "../support/inline-chapter-creation.ts";
import { MANUSCRIPT_EDITOR_SELECTOR } from "../support/manuscript-surface.ts";
import {
  LISTED_PROJECT, challenge, closeOpenedChapter, emptyProjectRoute, historicalProblem, mountApp, openedChapterRoute,
} from "./historical-acknowledgement-fixture.ts";
import { OWNER, PROJECT, createBrowserScenario, deleteJournal, jsonResponse, trackDatabase } from "./scenario.ts";

// A rename, an archive, and a restore of a Project show at the click, and a failure shows the state from before the
// click with one sentence (ADR 0123, #2300). Each test holds the answers of the Command Challenges.

const FIRST = "018f0000-0000-7001-8000-000000230001";
const SECOND = "018f0000-0000-7001-8000-000000230002";
const OLD = "018f0000-0000-7001-8000-000000230003";
const CHANGED = "项目已在别处更改，请刷新后重试。";
const UNCONFIRMED = "重命名未确认，标题已保留。请按 Enter 重试。";

type End = "applied" | "conflicted" | "failure" | "no answer" | "historical";
type Input = { title: string; archived?: boolean | undefined; expected_project_revision: string };

function answer(id: string, end: End, input: Input, revision: number): Response {
  if (end === "historical") return historicalProblem("The original acknowledgement cannot be recovered.");
  if (end === "failure") return jsonResponse({ schema_id: "storyos.problem.v1", code: "unavailable", message: "no" }, 503);
  if (end === "no answer") throw new TypeError("Failed to fetch");
  const scope = { owner_user_id: OWNER, project_id: id };
  return jsonResponse({ ...updateProjectFixture, project_scope: scope, receipt: { ...updateProjectFixture.receipt,
    project_scope: scope }, project: { project_id: id, title: input.title, open: { kind: "empty" } },
  effect: end === "conflicted" ? { kind: "conflicted", reason: "stale_project_revision" }
    : { ...updateProjectFixture.effect, title: input.title, revision: String(revision) } });
}

/**
 * The Command Challenges and the Update Project commands of a page. Each Challenge waits until `next` or `release`.
 * The record has the fields of each command that the author chose, with no keys, which are new for each run.
 */
function commands(end: End) {
  const waits: (() => void)[] = [];
  let holding = true;
  const sent: string[] = [];
  return {
    sent, held: () => waits.length,
    next: () => { waits.shift()?.(); },
    release: () => { holding = false; waits.splice(0).forEach((go) => { go(); }); },
    async route(method: string, path: string, init: RequestInit | undefined, apply: (id: string, input: Input) => number) {
      const id = /^\/api\/v1\/projects\/([^/]+)/.exec(path)?.[1];
      if (method === "POST" && path === `/api/v1/projects/${id}/anti-forgery-challenges`) {
        if (holding) await new Promise<void>((go) => { waits.push(go); });
        return jsonResponse(challenge());
      }
      if (method !== "PATCH" || id === undefined || path !== `/api/v1/projects/${id}`) return undefined;
      const { title, archived, expected_project_revision } = (JSON.parse(String(init?.body)) as
        { update_project_input: Input }).update_project_input;
      sent.push(JSON.stringify({ id, title, archived, expected_project_revision }));
      return answer(id, end, { title, archived, expected_project_revision }, end === "applied" ? apply(id, { title,
        ...(archived === undefined ? {} : { archived }), expected_project_revision }) : 0);
    },
  };
}

let cleanup: (() => Promise<void>) | undefined;
// A command that fails keeps its keys in the module for a new Enter, so each such test has its own revisions.
let unanswered = 100;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

/** The home page with First and Second Novel in the list, and Old Novel archived. `holdLists(n)` holds n list reads. */
async function home(end: End = "applied") {
  const revision = end === "applied" ? 1 : unanswered += 10;
  const rows = [{ id: FIRST, title: "First Novel", revision, archived: false },
    { id: SECOND, title: "Second Novel", revision, archived: false },
    { id: OLD, title: "Old Novel", revision: revision + 2, archived: true }];
  const command = commands(end);
  const lists: (() => void)[] = [];
  let holds = 0;
  let reads = 0;
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    if (method === "GET" && path === "/api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (method === "GET" && path === "/api/v1/projects") {
      reads += 1;
      // The answer has the Projects of the start of the read.
      const body = { schema_id: "storyos.query.project-list.response.v1", owner_user_id: OWNER,
        correlation_id: "018f0000-0000-7001-8000-000000230004", projects: rows.map((row) => ({
          project_scope: { owner_user_id: OWNER, project_id: row.id }, title: row.title, revision: String(row.revision),
          open: { kind: "empty" }, archived: row.archived })) };
      if (holds > 0) { holds -= 1; await new Promise<void>((go) => { lists.push(go); }); }
      return jsonResponse(body);
    }
    const response = await command.route(method, path, init, (id, given) => {
      const row = rows.find((each) => each.id === id)!;
      Object.assign(row, { title: given.title, archived: given.archived ?? row.archived, revision: row.revision + 1 });
      return row.revision;
    });
    if (response !== undefined) return response;
    unexpected.push(`${method} ${path}`);
    throw new Error(`unexpected request: ${method} ${path}`);
  };
  const { root } = await mountApp(fetchImpl, "/");
  cleanup = async () => { command.release(); lists.splice(0).forEach((go) => { go(); }); document.body.replaceChildren();
    expect(unexpected).toEqual([]); };
  const page = () => ({
    listed: [...root.querySelectorAll(".home-page > ul.project-list button[data-project-id]")].map((row) => row.textContent),
    archived: [...root.querySelectorAll("[data-archived-project-id]")].map((row) => row.textContent),
    summary: root.querySelector(".archived-projects summary")?.textContent,
    sentence: root.querySelector("[data-rename-error]")?.textContent,
    input: root.querySelector<HTMLInputElement>("form[data-rename] input")?.value,
  });
  await expect.poll(() => page().listed.length).toBe(2);
  return { root, page, ...command, reads: () => reads, holdLists: (count: number) => { holds = count; },
    nextList: () => { lists.shift()?.(); } };
}

const BEFORE = { listed: ["First Novel", "Second Novel"], archived: ["Old Novel"], summary: "已归档（1）",
  sentence: undefined, input: undefined };

async function menu(root: HTMLElement, id: string, action: string) {
  root.querySelector<HTMLButtonElement>(`div[data-project-id="${id}"] [data-project-menu]`)!.click();
  await expect.poll(() => root.querySelector(`div[data-project-id="${id}"] ${action}`) != null).toBe(true);
  root.querySelector<HTMLButtonElement>(`div[data-project-id="${id}"] ${action}`)!.click();
}

async function rename(root: HTMLElement, id: string, title: string) {
  await menu(root, id, "[data-begin-rename-project]");
  await expect.poll(() => root.querySelector("form[data-rename] input") != null).toBe(true);
  const input = root.querySelector<HTMLInputElement>("form[data-rename] input")!;
  input.value = title;
  input.form!.requestSubmit();
}

const restoreButton = (root: HTMLElement, id: string) =>
  root.querySelector(`[data-archived-project-id="${id}"]`)!.parentElement!.querySelector<HTMLButtonElement>("[data-restore-project]")!;

const ACTIONS = [
  { name: "a rename", act: (root: HTMLElement) => rename(root, FIRST, "  New  "),
    after: { ...BEFORE, listed: ["New", "Second Novel"] } },
  { name: "an archive", act: (root: HTMLElement) => menu(root, FIRST, "[data-archive-project]"),
    after: { ...BEFORE, listed: ["Second Novel"], archived: ["First Novel", "Old Novel"], summary: "已归档（2）" } },
  { name: "a restore", act: async (root: HTMLElement) => { restoreButton(root, OLD).click(); },
    after: { ...BEFORE, listed: ["First Novel", "Second Novel", "Old Novel"], archived: [], summary: undefined } },
];
const action = (name: string) => ACTIONS.find((each) => each.name === name)!;

it.each(ACTIONS)("shows $name in the home list at the click, and keeps it after the answer", async ({ act, after }) => {
  const page = await home();
  await act(page.root);
  await expect.poll(page.held).toBe(1);
  const clicked = page.page();
  page.release();
  await treeIsFree(page.root);
  await expect.poll(() => page.reads()).toBe(2);
  expect([clicked, page.page()]).toEqual([after, after]);
});

it.each(["during the wait", "after the answer"])(
  "does not show the old title for a list read that started before the answer and arrives %s", async (arrival) => {
    const page = await home();
    // The list read after an archive of Second Novel waits, and so does the list read after the rename.
    page.holdLists(2);
    await menu(page.root, SECOND, "[data-archive-project]");
    await expect.poll(page.held).toBe(1);
    page.next();
    await expect.poll(() => page.reads()).toBe(2);
    await rename(page.root, FIRST, "New");
    await expect.poll(page.held).toBe(1);
    if (arrival === "during the wait") page.nextList();
    page.release();
    await treeIsFree(page.root);
    await expect.poll(() => page.reads()).toBe(3);
    const answered = page.page().listed;
    const listed = [];
    for (const _ of [1, 2]) {
      page.nextList();
      await new Promise((resolve) => { setTimeout(resolve, 100); });
      listed.push(page.page().listed);
    }
    expect([answered, ...listed]).toEqual([["New"], ["New"], ["New"]]);
  });

const FAILURES = (["conflicted", "failure", "no answer", "historical"] as const).flatMap((end) => {
  const sentence = (unconfirmed: string) => end === "conflicted" ? CHANGED
    : end === "historical" ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE : unconfirmed;
  return [{ name: "a rename", end, sentence: sentence(UNCONFIRMED), input: "  New  " },
    { name: "an archive", end, sentence: sentence("归档未确认。请重试。"), input: undefined },
    { name: "a restore", end, sentence: sentence("恢复未确认。请重试。"), input: undefined }];
});

it.each(FAILURES)("shows $name that ends $end at the click, and then the list before it with one sentence",
  async ({ name, end, sentence, input }) => {
    const page = await home(end);
    await action(name).act(page.root);
    await expect.poll(page.held).toBe(1);
    const clicked = page.page();
    page.release();
    await expect.poll(() => page.page().sentence).toBe(sentence);
    expect([clicked, page.page()]).toEqual([action(name).after, { ...BEFORE, sentence, input }]);
  });

it.each([{ focus: "nowhere", focused: true }, { focus: "in another input", focused: false }])(
  "gives the focus to the input of a failed rename only when the focus is nowhere: $focus", async ({ focus, focused }) => {
    const page = await home("failure");
    await rename(page.root, FIRST, "New");
    await expect.poll(page.held).toBe(1);
    const other = page.root.querySelector<HTMLInputElement>('form.project-create input[name="title"]')!;
    if (focus !== "nowhere") other.focus();
    page.release();
    await expect.poll(() => page.page().input).toBe("New");
    expect(document.activeElement === page.root.querySelector("form[data-rename] input")).toBe(focused);
  });

it.each([
  { name: "a rename", buttons: (root: HTMLElement) => [...root.querySelectorAll<HTMLButtonElement>(
    `div[data-project-id="${FIRST}"] :is([data-begin-rename-project], [data-archive-project], [data-delete-project])`)] },
  { name: "an archive", buttons: (root: HTMLElement) => [...root.querySelector(`[data-archived-project-id="${FIRST}"]`)!
    .parentElement!.querySelectorAll<HTMLButtonElement>("button")] },
])("waits with each action of a Project during $name, and sends an action of another Project", async ({ name, buttons }) => {
  const page = await home();
  await action(name).act(page.root);
  await expect.poll(page.held).toBe(1);
  if (name === "a rename") page.root.querySelector<HTMLButtonElement>(`div[data-project-id="${FIRST}"] [data-project-menu]`)!.click();
  await expect.poll(() => buttons(page.root).length).toBe(name === "a rename" ? 3 : 2);
  const waiting = buttons(page.root).map((button) => button.disabled);
  await menu(page.root, SECOND, "[data-archive-project]");
  await expect.poll(page.held).toBe(2);
  page.release();
  await treeIsFree(page.root);
  expect({ waiting: [...new Set(waiting)], sent: page.sent.length }).toEqual({ waiting: [true], sent: 2 });
});

it("sends the requests of each action of the home list as before", async () => {
  const page = await home();
  for (const [index, { act }] of ACTIONS.entries()) {
    await act(page.root);
    await expect.poll(page.held).toBe(1);
    page.next();
    await expect.poll(() => page.reads()).toBe(index + 2);
  }
  expect(page.sent).toEqual([
    `{"id":"${FIRST}","title":"New","expected_project_revision":"1"}`,
    `{"id":"${FIRST}","title":"New","archived":true,"expected_project_revision":"2"}`,
    `{"id":"${OLD}","title":"Old Novel","archived":false,"expected_project_revision":"3"}`,
  ]);
});

/** The open Project in the workspace or in the Empty Project view, with its heading and its tab title. */
async function opened(place: "workspace" | "Empty Project view") {
  const scenario = createBrowserScenario();
  const command = commands("applied");
  let revision = 1;
  const projectId = place === "workspace" ? PROJECT : LISTED_PROJECT;
  // The panels are not about these tests.
  const panels = (method: string) => method === "GET"
    ? jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "no" }, 404) : undefined;
  const base = place === "workspace" ? openedChapterRoute(scenario, "3", [], panels) : emptyProjectRoute([], panels);
  let ready = false;
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    // The open of the Editor Session also asks for a Challenge.
    const response = ready ? await command.route(method, path, init, () => { revision += 1; return revision; }) : undefined;
    const answered = response ?? await base(method, path);
    if (answered === undefined) unexpected.push(`${method} ${path}`);
    return answered ?? jsonResponse({}, 404);
  };
  const databases = new Set<IDBDatabase>();
  await deleteJournal(scenario.journalName);
  const loaded = await mountApp(fetchImpl, `/projects/${projectId}`);
  if (loaded.state.kind === "project-ready" && loaded.state.editor.kind === "editor-ready") {
    trackDatabase(loaded.state.editor.database, databases);
  }
  cleanup = async () => { command.release(); await closeOpenedChapter(scenario, databases); expect(unexpected).toEqual([]); };
  const root = loaded.root;
  await expect.poll(() => root.querySelector(".project-heading h1") != null).toBe(true);
  if (place === "workspace") await expect.poll(() => root.querySelector(MANUSCRIPT_EDITOR_SELECTOR) != null).toBe(true);
  ready = true;
  return { root, projectId, ...command,
    shown: () => [root.querySelector(".project-heading h1")?.textContent, document.title] };
}

const PLACES = [{ place: "workspace" as const, tab: "Chapter A · New" }, { place: "Empty Project view" as const, tab: "New" }];

it.each(PLACES)("shows a rename in the heading and the tab title of the $place at the click", async ({ place, tab }) => {
  const view = await opened(place);
  await rename(view.root, view.projectId, "  New  ");
  await expect.poll(view.held).toBe(1);
  const clicked = view.shown();
  view.release();
  await treeIsFree(view.root);
  expect([clicked, view.shown()]).toEqual([["New", tab], ["New", tab]]);
});

it.each(PLACES)("sends the request of a rename in the $place as before", async ({ place }) => {
  const view = await opened(place);
  await rename(view.root, view.projectId, "  New  ");
  await expect.poll(view.held).toBe(1);
  view.release();
  await expect.poll(() => view.sent).toEqual([`{"id":"${view.projectId}","title":"New","expected_project_revision":"1"}`]);
});

it.each(PLACES)("waits with each action of the Project during a rename in the $place", async ({ place }) => {
  const view = await opened(place);
  await rename(view.root, view.projectId, "New");
  await expect.poll(view.held).toBe(1);
  view.root.querySelector<HTMLButtonElement>(".project-heading [data-project-menu], [data-project-menu]")!.click();
  await expect.poll(() => view.root.querySelector("[data-begin-rename-project]") != null).toBe(true);
  const waiting = [...view.root.querySelectorAll<HTMLButtonElement>(
    ":is([data-begin-rename-project], [data-archive-project], [data-delete-project])")].map((button) => button.disabled);
  view.release();
  await treeIsFree(view.root);
  expect(waiting.length > 0 && waiting.every(Boolean)).toBe(true);
});
