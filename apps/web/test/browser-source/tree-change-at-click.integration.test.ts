import { afterEach, describe, expect, it } from "vitest";

import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "../../src/historical-acknowledgement.ts";
import { loadStoryOSWebState } from "../../src/app.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { MANUSCRIPT_EDITOR_SELECTOR } from "../support/manuscript-surface.ts";
import {
  challenge,
  closeOpenedChapter,
  historicalProblem,
  openedChapterRoute,
  VOLUME,
} from "./historical-acknowledgement-fixture.ts";
import { CHAPTER, PROJECT, createBrowserScenario, deleteJournal, jsonResponse, trackDatabase } from "./scenario.ts";

// The tree shows each change of the author at the click, and a failure shows the tree from before the click with one
// sentence (ADR 0123, #2294). Each test holds the answer of the Command Challenge while it reads the tree.

const CHAPTER_B = "018f0000-0000-7001-8000-000000229402";
const CHAPTER_C = "018f0000-0000-7001-8000-000000229403";
const CREATED = "018f0000-0000-7001-8000-000000229404";
const VOLUME_B = "018f0000-0000-7001-8000-000000229405";
const API = `/api/v1/projects/${PROJECT}`;

type Volume = { volume_id: string; title: string; order: string; chapters: { chapter_id: string; title: string; order: string }[] };
type End = "applied" | "conflicted" | "refused" | "failure" | "no answer" | "historical" | "unopened";
type Held = { reached: Promise<void>; release: () => void };

function held(): Held & { arrive: () => void; wait: Promise<void> } {
  let release!: () => void, arrive!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const reached = new Promise<void>((resolve) => { arrive = resolve; });
  return { reached, release, arrive, wait };
}

const numbered = <Item extends { order: string }>(items: Item[]) => items.map((item, index) => ({ ...item, order: String(index + 1) }));

/** The tree of the Server after an applied command, from the body of the command. */
function applied(volumes: Volume[], method: string, path: string, body: Record<string, Record<string, string>>): Volume[] {
  const input = Object.values(body)[1] ?? {};
  const [, kind, id, sub] = path.slice(API.length).split("/");
  if (method === "DELETE") {
    return kind === "volumes" ? numbered(volumes.filter((volume) => volume.volume_id !== id))
      : volumes.map((volume) => ({ ...volume, chapters: numbered(volume.chapters.filter((chapter) => chapter.chapter_id !== id)) }));
  }
  if (method === "POST" && kind === "volumes" && sub === "chapters") {
    return volumes.map((volume) => volume.volume_id !== id ? volume
      : { ...volume, chapters: numbered([...volume.chapters, { chapter_id: CREATED, title: input.title!, order: "" }]) });
  }
  if (method === "POST") return numbered([...volumes, { volume_id: VOLUME_B, title: input.title!, order: "", chapters: [] }]);
  const move = <Item extends { order: string }>(items: Item[], at: number) => {
    const next = [...items];
    const [item] = next.splice(at, 1);
    next.splice(Number(input.order) - 1, 0, { ...item!, title: input.title });
    return numbered(next);
  };
  return kind === "volumes" ? move(volumes, volumes.findIndex((volume) => volume.volume_id === id))
    : volumes.map((volume) => {
      const at = volume.chapters.findIndex((chapter) => chapter.chapter_id === id);
      return at < 0 ? volume : { ...volume, chapters: move(volume.chapters, at) };
    });
}

function effect(method: string, path: string, end: End): Response {
  if (end === "historical") return historicalProblem("The original acknowledgement cannot be recovered.");
  if (end === "failure") return jsonResponse({ schema_id: "storyos.problem.v1", code: "unavailable", message: "no" }, 503);
  if (end === "no answer") throw new TypeError("Failed to fetch");
  if (end === "conflicted") return jsonResponse({ effect: { kind: "conflicted", reason: "stale_tree_revision" } });
  if (end === "refused") {
    return jsonResponse({ effect: { kind: "refused", reason: path.includes("/volumes/") && method === "DELETE"
      ? "nonempty_volume" : "invalid_title" } });
  }
  return jsonResponse({ effect: { kind: "authoritative_applied", tree_revision: "4", order: "1", title: "",
    chapter_id: CREATED, volume_id: VOLUME_B } });
}

let cleanup: (() => Promise<void>) | undefined;
// A command that fails can keep its keys in the module for a new Enter, so each such test has its own tree revision.
let unanswered = 100;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

/**
 * Opens the Chapter `A` in a tree of the Volume `A` (Chapters A, B, C) and the Volume `B` with no Chapter. Each command
 * ends with `end`. The Challenge answer of the first command waits for `challenge.release`. `holdTree` holds the next
 * tree read after the first command.
 */
async function open(end: End = "applied", options: { holdTree?: boolean } = {}) {
  const scenario = createBrowserScenario();
  let volumes: Volume[] = [
    { volume_id: VOLUME, title: "Volume A", order: "1", chapters: [
      { chapter_id: CHAPTER, title: "A", order: "1" }, { chapter_id: CHAPTER_B, title: "B", order: "2" },
      { chapter_id: CHAPTER_C, title: "C", order: "3" }] },
    { volume_id: VOLUME_B, title: "Volume B", order: "2", chapters: [] },
  ];
  const revision = end === "applied" || end === "unopened" ? "3" : String(unanswered += 1);
  const gate = held();
  const treeGate = held();
  const sent: string[] = [];
  let recording = false;
  let commands = 0;
  let challenges = 0;
  let commanded = false;
  let readsAfter = 0;
  const base = openedChapterRoute(scenario, "3", [], () => undefined);
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, Record<string, string>> : undefined;
    // The keys of a command and its digest are new for each run, so the record leaves them out.
    const { canonical_command_digest: _digest, idempotency_key: _key, ...shown } = (body ?? {}) as Record<string, unknown>;
    for (const [field, value] of Object.entries(shown)) {
      if (typeof value !== "object" || value === null) continue;
      const { correlation_id: _id, ...fields } = value as Record<string, string>;
      shown[field] = fields;
    }
    if (recording) sent.push(`${method} ${path}${body === undefined ? "" : ` ${JSON.stringify(shown)}`}`);
    if (path === `${API}/manuscript/tree`) {
      const read = volumes;
      if (commanded) readsAfter += 1;
      if (commanded && options.holdTree === true) { options.holdTree = false; treeGate.arrive(); await treeGate.wait; }
      return jsonResponse({ schema_id: "storyos.query.manuscript-tree.response.v1", correlation_id: CREATED,
        project_scope: scenario.project.project_scope, tree_revision: commanded ? "4" : revision,
        snapshot: { snapshot_id: CREATED, project_scope: scenario.project.project_scope }, volumes: read });
    }
    if (path === `${API}/anti-forgery-challenges`) {
      // The open of the Editor Session also asks for a Challenge.
      if (recording) challenges += 1;
      if (recording && challenges === 1) { gate.arrive(); await gate.wait; }
      return jsonResponse(challenge());
    }
    if (/\/(chapters|volumes)(\/|$)/.test(path.slice(API.length)) && method !== "GET") {
      commands += 1;
      commanded = true;
      const answer = effect(method, path, end);
      if (end === "applied" || end === "unopened") volumes = applied(volumes, method, path, body ?? {});
      return answer;
    }
    if (end === "unopened" && commanded && method === "GET" && path === API) throw new TypeError("Failed to fetch");
    const response = await base(method, path);
    if (response === undefined) throw new Error(`unexpected request: ${method} ${path}`);
    return response;
  };
  const openDatabases = new Set<IDBDatabase>();
  await deleteJournal(scenario.journalName);
  // The open after a delete in an earlier test keeps a connection to the Journal, and the delete of the Journal above
  // marks the Project deleted in this tab.
  sessionStorage.removeItem(`deleted_project:${PROJECT}`);
  document.body.innerHTML = '<main id="app"></main>';
  const loaded = await loadStoryOSWebState({ documentImpl: document, fetchImpl, indexedDBImpl: indexedDB,
    locationImpl: { origin: location.origin, pathname: `/projects/${PROJECT}` }, cryptoImpl: crypto });
  if (loaded.state.kind === "project-ready" && loaded.state.editor.kind === "editor-ready") {
    trackDatabase(loaded.state.editor.database, openDatabases);
  }
  // The view stops at the end of the test, so an open after a delete does not go on into the next test.
  const view = mountStage1View(loaded.root, loaded);
  cleanup = async () => {
    gate.release(); treeGate.release();
    view.unmount();
    await closeOpenedChapter(scenario, openDatabases);
  };
  const root = loaded.root;
  const tree = () => root.querySelector('nav[aria-label="稿件目录"]')!;
  await expect.poll(() => tree()?.querySelector(`[data-chapter-id="${CHAPTER_C}"]`) != null, { timeout: 15_000 }).toBe(true);
  await expect.poll(() => root.querySelector(MANUSCRIPT_EDITOR_SELECTOR) != null).toBe(true);
  recording = true;
  return {
    root, gate, treeGate, sent,
    commands: () => commands,
    /** The number of tree reads that started after the first command. */
    readsAfter: () => readsAfter,
    /** Each Volume of the tree with the titles of its Chapters. */
    outline: () => [...tree().querySelectorAll(":scope > ul > li")].map((volume) => [
      title(volume.querySelector(":scope > .volume-row") ?? volume),
      [...volume.querySelectorAll(":scope > ul > li")].map(title),
    ]),
    sentence: () => tree().querySelector("[data-rename-chapter-error], [data-rename-volume-error], [data-create-chapter-error], [data-create-volume-error]")?.textContent
      ?? root.querySelector('[role="alert"]')?.textContent,
    input: () => tree().querySelector<HTMLInputElement>("form input"),
  };
}

type Opened = Awaited<ReturnType<typeof open>>;
/** The title of a row, or `✎` and the value of its title input. */
const title = (row: Element) => row.querySelector("[data-chapter-title], [data-volume-title]")?.textContent
  ?? `✎${row.querySelector("input")?.value}`;
const click = (root: ParentNode, selector: string) => root.querySelector<HTMLButtonElement>(selector)!.click();

async function menu(page: Opened, row: string, action: string) {
  click(page.root, `${row} [data-chapter-menu], ${row} [data-create-chapter-menu]`);
  await expect.poll(() => document.querySelector(action) != null).toBe(true);
  click(document, action);
}

async function type(page: Opened, title: string) {
  await expect.poll(() => page.input() != null).toBe(true);
  const input = page.input()!;
  input.value = title;
  input.form!.requestSubmit();
}

const CHAPTER_ROW = (id: string) => `li[data-chapter-id="${id}"]`;
const VOLUME_ROW = (id: string) => `li[data-volume-id="${id}"] > .volume-row`;

/** Each action of the tree, and the tree after it. */
const ACTIONS: { name: string; act: (page: Opened) => Promise<void>; outline: unknown[] }[] = [
  { name: "a rename of a Chapter", act: async (page) => {
    await menu(page, CHAPTER_ROW(CHAPTER_B), "[data-begin-rename-chapter]"); await type(page, "New");
  }, outline: [["Volume A", ["A", "New", "C"]], ["Volume B", []]] },
  { name: "a rename of a Volume", act: async (page) => {
    await menu(page, VOLUME_ROW(VOLUME_B), "[data-begin-rename-volume]"); await type(page, "New");
  }, outline: [["Volume A", ["A", "B", "C"]], ["New", []]] },
  { name: "a move up of a Chapter", act: (page) => menu(page, CHAPTER_ROW(CHAPTER_C), '[data-chapter-move="up"]'),
    outline: [["Volume A", ["A", "C", "B"]], ["Volume B", []]] },
  { name: "a move down of a Chapter", act: (page) => menu(page, CHAPTER_ROW(CHAPTER), '[data-chapter-move="down"]'),
    outline: [["Volume A", ["B", "A", "C"]], ["Volume B", []]] },
  { name: "a move up of a Volume", act: (page) => menu(page, VOLUME_ROW(VOLUME_B), '[data-volume-move="up"]'),
    outline: [["Volume B", []], ["Volume A", ["A", "B", "C"]]] },
  { name: "a move down of a Volume", act: (page) => menu(page, VOLUME_ROW(VOLUME), '[data-volume-move="down"]'),
    outline: [["Volume B", []], ["Volume A", ["A", "B", "C"]]] },
  { name: "a create of a Chapter", act: async (page) => {
    await menu(page, VOLUME_ROW(VOLUME), '[data-chapter-placement="append"]'); await type(page, "New");
  }, outline: [["Volume A", ["A", "B", "C", "New"]], ["Volume B", []]] },
  { name: "a create of a Volume", act: async (page) => {
    click(page.root, "[data-add-chapter]");
    await expect.poll(() => document.querySelector("[data-create-volume-action]") != null).toBe(true);
    click(document, "[data-create-volume-action]");
    await type(page, "New");
  }, outline: [["Volume A", ["A", "B", "C"]], ["Volume B", []], ["New", []]] },
  { name: "a delete of a Chapter", act: async (page) => {
    await menu(page, CHAPTER_ROW(CHAPTER_B), "[data-delete-chapter]");
    click(page.root, `[data-confirm-delete-chapter="${CHAPTER_B}"]`);
  }, outline: [["Volume A", ["A", "C"]], ["Volume B", []]] },
  { name: "a delete of a Volume", act: async (page) => {
    await menu(page, VOLUME_ROW(VOLUME_B), "[data-delete-volume]");
    click(page.root, `[data-confirm-delete-volume="${VOLUME_B}"]`);
  }, outline: [["Volume A", ["A", "B", "C"]]] },
];
const BEFORE = [["Volume A", ["A", "B", "C"]], ["Volume B", []]];
const action = (name: string) => ACTIONS.find((row) => row.name === name)!;

describe("a change of the manuscript tree at the click (ADR 0123)", () => {
  it.each(ACTIONS)("shows $name at the click, before the answer of its Challenge, and after the tree read",
    async ({ act, outline }) => {
      const page = await open();
      await act(page);
      await page.gate.reached;
      expect(page.outline()).toEqual(outline);
      page.gate.release();
      await expect.poll(() => page.readsAfter()).toBe(1);
      await expect.poll(() => page.outline()).toEqual(outline);
      expect(page.commands()).toBe(1);
    });

  it("gives the new row of a create no menu and no address before the answer, so a click on it sends nothing", async () => {
    const page = await open();
    await action("a create of a Chapter").act(page);
    await page.gate.reached;
    const row = [...page.root.querySelectorAll<HTMLElement>("[data-chapter-title]")].find((title) => title.textContent === "New")!;
    row.click();
    expect([row.closest("li")?.querySelector("[data-chapter-menu]"), row.closest("[data-chapter-id]"),
      page.sent.filter((entry) => !entry.startsWith("POST")).length]).toEqual([null, null, 0]);
  });

  const RENAMED_CHAPTER = [["Volume A", ["A", "✎New", "C"]], ["Volume B", []]];
  const RENAMED_VOLUME = [["Volume A", ["A", "B", "C"]], ["✎New", []]];
  const CREATED_CHAPTER = [["Volume A", ["A", "B", "C", "✎New"]], ["Volume B", []]];
  const CREATED_VOLUME = [["Volume A", ["A", "B", "C"]], ["Volume B", []], ["✎New", []]];
  const FAILURES: { name: string; end: End; sentence: string; after: unknown[] }[] = [
    { name: "a rename of a Chapter", end: "conflicted", sentence: "目录已改变，请刷新后重试。", after: RENAMED_CHAPTER },
    { name: "a rename of a Chapter", end: "refused", sentence: "无法重命名章节。", after: RENAMED_CHAPTER },
    { name: "a rename of a Chapter", end: "failure", sentence: "重命名未确认，标题已保留。请按 Enter 重试。", after: RENAMED_CHAPTER },
    { name: "a rename of a Chapter", end: "no answer", sentence: "重命名未确认，标题已保留。请按 Enter 重试。", after: RENAMED_CHAPTER },
    { name: "a rename of a Chapter", end: "historical", sentence: HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, after: RENAMED_CHAPTER },
    { name: "a rename of a Volume", end: "refused", sentence: "无法重命名卷。", after: RENAMED_VOLUME },
    { name: "a move up of a Chapter", end: "conflicted", sentence: "目录已改变，请刷新后重试。", after: BEFORE },
    { name: "a move up of a Chapter", end: "refused", sentence: "无法移动章节。", after: BEFORE },
    { name: "a move up of a Volume", end: "failure", sentence: "移动未确认。请重试。", after: BEFORE },
    { name: "a create of a Chapter", end: "conflicted", sentence: "目录已改变，请取消后重新选择位置。", after: CREATED_CHAPTER },
    { name: "a create of a Volume", end: "conflicted", sentence: "目录已改变，请刷新后重试。", after: CREATED_VOLUME },
    { name: "a create of a Volume", end: "refused", sentence: "无法创建卷，请检查标题。", after: CREATED_VOLUME },
    { name: "a create of a Volume", end: "no answer", sentence: "创建未确认，标题已保留。请按 Enter 重试。", after: CREATED_VOLUME },
    { name: "a delete of a Chapter", end: "refused", sentence: "无法删除章节。", after: BEFORE },
    { name: "a delete of a Volume", end: "failure", sentence: "无法删除卷。", after: BEFORE },
  ];
  it.each(FAILURES)("shows the tree from before the click, one sentence, and the typed title after $name ends $end",
    async ({ name, end, sentence, after }) => {
      const page = await open(end);
      await action(name).act(page);
      await page.gate.reached;
      expect(page.outline()).toEqual(action(name).outline);
      page.gate.release();
      await expect.poll(() => page.sentence()).toBe(sentence);
      expect(page.outline()).toEqual(after);
    });

  it("changes nothing at the click of a delete of a Volume with Chapters, and shows the refusal", async () => {
    const page = await open("refused");
    await menu(page, VOLUME_ROW(VOLUME), "[data-delete-volume]");
    click(page.root, `[data-confirm-delete-volume="${VOLUME}"]`);
    await page.gate.reached;
    expect(page.outline()).toEqual(BEFORE);
    page.gate.release();
    await expect.poll(() => page.sentence()).toBe("无法删除卷。");
    expect(page.outline()).toEqual(BEFORE);
  });

  it("keeps the deleted row away and says so when the open after an applied delete fails", async () => {
    const page = await open("unopened");
    await action("a delete of a Chapter").act(page);
    await page.gate.reached;
    page.gate.release();
    await expect.poll(() => page.sentence()).toBe("章节已删除，但页面没有更新。请刷新。");
    expect(page.outline()).toEqual(action("a delete of a Chapter").outline);
  });

  it.each([
    { name: "in the editor", focus: true },
    { name: "nowhere", focus: false },
  ])("gives the focus to the typed title after a failed rename only when the focus is nowhere: $name",
    async ({ focus }) => {
      const page = await open("conflicted");
      await action("a rename of a Chapter").act(page);
      await page.gate.reached;
      const editor = page.root.querySelector<HTMLElement>(`${MANUSCRIPT_EDITOR_SELECTOR} [contenteditable="true"], ${MANUSCRIPT_EDITOR_SELECTOR}[contenteditable="true"]`)!;
      if (focus) editor.focus(); else (document.activeElement as HTMLElement | null)?.blur();
      page.gate.release();
      await expect.poll(() => page.sentence()).toBe("目录已改变，请刷新后重试。");
      expect([page.input()?.value, document.activeElement === (focus ? editor : page.input())]).toEqual(["New", true]);
      // One Enter sends the typed title one time.
      page.input()!.form!.requestSubmit();
      await expect.poll(() => page.commands()).toBe(2);
    });

  it("sends no second change of the tree before the tree read after the answer, and keeps a refused title in its form",
    async () => {
      const page = await open("applied", { holdTree: true });
      await action("a move up of a Chapter").act(page);
      await page.gate.reached;
      // During the wait for the answer.
      await action("a rename of a Volume").act(page);
      expect(page.input()?.value).toBe("New");
      page.gate.release();
      await page.treeGate.reached;
      // Between the answer and the tree read after it.
      await action("a delete of a Chapter").act(page);
      expect({ commands: page.commands(), outline: page.outline() })
        .toEqual({ commands: 1, outline: [["Volume A", ["A", "C", "B"]], ["✎New", []]] });
      page.treeGate.release();
      await expect.poll(() => page.readsAfter()).toBe(1);
      expect(page.commands()).toBe(1);
    });

  it.each(ACTIONS)("sends the requests of $name as before the change", async ({ name, act }) => {
    const page = await open();
    page.gate.release();
    await act(page);
    await expect.poll(() => page.readsAfter()).toBe(1);
    // The open after a delete reads in parallel, so the record stops at the command and its tree read.
    const command = page.sent.findIndex((entry) => /^(PATCH|POST|DELETE) [^ ]*\/(chapters|volumes)/.test(entry));
    const read = page.sent.findIndex((entry, index) => index > command && entry === TREE_READ);
    expect([...page.sent.slice(0, command + 1), page.sent[read]]).toEqual(REQUESTS[name]);
  });
});

const TREE_READ = `GET ${API}/manuscript/tree`;
const ENVELOPE = { client_contract_revision: "storyos.web-client.release-1.v3",
  security_policy_revision: "storyos.web-security-policy.release-1.v1" };
/** The Challenge and the command of one tree command, on the tree revision `3`. */
const sentCommand = (method: string, route: string, path: string, schema: string, input: Record<string, string>) => [
  `POST ${API}/anti-forgery-challenges ${JSON.stringify({ method, route_template: `/api/v1/projects/{project_id}/${route}`,
    command_schema: `storyos.command.${schema}.request.v1` })}`,
  `${method} ${API}/${path} ${JSON.stringify({ command_schema: `storyos.command.${schema}.request.v1`,
    [`${schema.replace("-", "_")}_input`]: { ...input, expected_tree_revision: "3", ...ENVELOPE } })}`,
];
const update = (item: "chapter" | "volume", id: string, title: string, order: string) => [...sentCommand("PATCH",
  `${item}s/{${item}_id}`, `${item}s/${id}`, `update-${item}`, { title, order }), TREE_READ];
const REQUESTS: Record<string, string[]> = {
  "a rename of a Chapter": update("chapter", CHAPTER_B, "New", "2"),
  "a rename of a Volume": update("volume", VOLUME_B, "New", "2"),
  "a move up of a Chapter": update("chapter", CHAPTER_C, "C", "2"),
  "a move down of a Chapter": update("chapter", CHAPTER, "A", "2"),
  "a move up of a Volume": update("volume", VOLUME_B, "Volume B", "1"),
  "a move down of a Volume": update("volume", VOLUME, "Volume A", "2"),
  "a create of a Chapter": [...sentCommand("POST", "volumes/{volume_id}/chapters", `volumes/${VOLUME}/chapters`,
    "create-chapter", { title: "New" }), TREE_READ],
  "a create of a Volume": [...sentCommand("POST", "volumes", "volumes", "create-volume", { title: "New" }), TREE_READ],
  "a delete of a Chapter": [TREE_READ, ...sentCommand("DELETE", "chapters/{chapter_id}", `chapters/${CHAPTER_B}`,
    "delete-chapter", {}), TREE_READ],
  "a delete of a Volume": [TREE_READ, ...sentCommand("DELETE", "volumes/{volume_id}", `volumes/${VOLUME_B}`,
    "delete-volume", {}), TREE_READ],
};
