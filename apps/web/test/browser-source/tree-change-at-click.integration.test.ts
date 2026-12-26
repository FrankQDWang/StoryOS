import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { userEvent } from "vitest/browser";

import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import createChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-chapter.json";
import createVolumeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-volume.json";
import deleteChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/delete-chapter.json";
import deleteVolumeFixture from "../../../../generated/golden-wire/storyos-public-release-1/delete-volume.json";
import openProposalsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-chapter-open-proposals.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import statisticsFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-statistics.json";
import updateChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-chapter.json";
import updateVolumeFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-volume.json";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "../../src/historical-acknowledgement.ts";
import { loadStoryOSWebState } from "../../src/app.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { focusManuscriptEnd, MANUSCRIPT_EDITOR_SELECTOR } from "../support/manuscript-surface.ts";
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
const CREATED_VOLUME = "018f0000-0000-7001-8000-000000229406";
const API = `/api/v1/projects/${PROJECT}`;
const NOT_FOUND = { schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." };

type Chapter = { chapter_id: string; title: string; order: string };
type Volume = { volume_id: string; title: string; order: string; chapters: Chapter[] };
type End = "applied" | "conflicted" | "refused" | "failure" | "no answer" | "historical" | "unopened";
type Input = { title?: string; order?: string; placement?: { kind: "before" | "after"; chapter_id: string } };
type Command = { schema: string; id: string };

function held() {
  let release!: () => void, arrive!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const reached = new Promise<void>((resolve) => { arrive = resolve; });
  return { reached, release, arrive, wait };
}

const numbered = <Item extends { order: string }>(items: Item[]) => items.map((item, index) => ({ ...item, order: String(index + 1) }));
const idOf = (item: Volume | Chapter) => "chapter_id" in item ? item.chapter_id : item.volume_id;

function commandOf(method: string, path: string): Command | undefined {
  const sub = path.slice(API.length);
  const chapter = [CHAPTER, CHAPTER_B, CHAPTER_C].find((id) => sub === `/chapters/${id}`);
  const volume = [VOLUME, VOLUME_B].find((id) => sub === `/volumes/${id}`);
  if (method === "PATCH" && chapter !== undefined) return { schema: "update-chapter", id: chapter };
  if (method === "PATCH" && volume !== undefined) return { schema: "update-volume", id: volume };
  if (method === "DELETE" && chapter !== undefined) return { schema: "delete-chapter", id: chapter };
  if (method === "DELETE" && volume !== undefined) return { schema: "delete-volume", id: volume };
  const parent = [VOLUME, VOLUME_B].find((id) => sub === `/volumes/${id}/chapters`);
  if (method === "POST" && parent !== undefined) return { schema: "create-chapter", id: parent };
  if (method === "POST" && sub === "/volumes") return { schema: "create-volume", id: CREATED_VOLUME };
  return undefined;
}

/** The tree of the Server after an applied command. */
function applied(volumes: Volume[], { schema, id }: Command, input: Input): Volume[] {
  const move = <Item extends Volume | Chapter>(items: Item[]): Item[] => {
    const at = items.findIndex((item) => idOf(item) === id);
    if (at < 0) return items;
    const next = [...items];
    const [item] = next.splice(at, 1);
    next.splice(Number(input.order) - 1, 0, { ...item!, title: input.title! });
    return numbered(next);
  };
  if (schema === "delete-volume") return numbered(volumes.filter((volume) => volume.volume_id !== id));
  if (schema === "delete-chapter") {
    return volumes.map((volume) => ({ ...volume, chapters: numbered(volume.chapters.filter((chapter) => chapter.chapter_id !== id)) }));
  }
  if (schema === "create-volume") return numbered([...volumes, { volume_id: id, title: input.title!, order: "", chapters: [] }]);
  if (schema === "update-volume") return move(volumes);
  if (schema === "update-chapter") return volumes.map((volume) => ({ ...volume, chapters: move(volume.chapters) }));
  return volumes.map((volume) => {
    if (volume.volume_id !== id) return volume;
    const next = [...volume.chapters];
    const near = next.findIndex((chapter) => chapter.chapter_id === input.placement?.chapter_id);
    next.splice(near < 0 ? next.length : input.placement?.kind === "after" ? near + 1 : near, 0,
      { chapter_id: CREATED, title: input.title!, order: "" });
    return { ...volume, chapters: numbered(next) };
  });
}

/** The answer of `command` that is not applied and ends with `end`. `volumes` is the Server tree. */
function answer(command: Command, end: End, volumes: Volume[], moves: boolean): Response {
  if (end === "historical") return historicalProblem("The original acknowledgement cannot be recovered.");
  if (end === "failure") return jsonResponse({ schema_id: "storyos.problem.v1", code: "unavailable", message: "no" }, 503);
  if (end === "no answer") throw new TypeError("Failed to fetch");
  if (end === "conflicted") return jsonResponse({ effect: { kind: "conflicted", reason: "stale_tree_revision" } });
  if (end === "refused") {
    const reason = { "update-chapter": moves ? "invalid_order" : "invalid_title",
      "update-volume": moves ? "invalid_order" : "invalid_title", "create-volume": "invalid_title",
      "create-chapter": volumes.some((volume) => volume.volume_id === command.id) ? "invalid_placement" : "invalid_volume_join",
      "delete-chapter": "invalid_chapter_join", "delete-volume": "nonempty_volume",
    }[command.schema];
    return jsonResponse({ effect: { kind: "refused", reason } });
  }
  throw new Error(`The command ${command.schema} has no end ${end}`);
}

/** The answer of an applied command. `volumes` and `revision` are the Server tree after it. */
function appliedAnswer(command: Command, input: Input, volumes: Volume[], revision: number): object {
  const order = (id: string) => volumes.flatMap((volume) => [volume, ...volume.chapters]).find((item) => idOf(item) === id)?.order;
  const effect = {
    "update-chapter": { ...updateChapterFixture.effect, chapter_id: command.id, title: input.title, order: input.order },
    "update-volume": { ...updateVolumeFixture.effect, volume_id: command.id, title: input.title, order: input.order },
    "create-chapter": { ...createChapterFixture.effect, chapter_id: CREATED, volume_id: VOLUME, title: input.title,
      order: order(CREATED), current_chapter_id: CHAPTER },
    "create-volume": { ...createVolumeFixture.effect, volume_id: CREATED_VOLUME, title: input.title, order: order(CREATED_VOLUME) },
    "delete-chapter": { ...deleteChapterFixture.effect, chapter_id: command.id, volume_id: VOLUME },
    "delete-volume": { ...deleteVolumeFixture.effect, volume_id: command.id },
  }[command.schema];
  return { receipt: updateChapterFixture.receipt, effect: { ...effect, tree_revision: String(revision) } };
}

const TREE_SENTENCES = "[data-rename-chapter-error], [data-rename-volume-error], [data-create-chapter-error], [data-create-volume-error]";
let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

/**
 * Opens the Chapter `A` in a tree of the Volume `A` (Chapters A, B, C) and the Volume `B` with no Chapter. Each command
 * ends with `end`, and an applied one is followed by a rename of the Chapter C to `C2` in another tab. The first
 * Challenge waits for `gate.release`. `holdTree` holds the first tree read after the first command, and with `failTree`
 * each tree read after it fails. `ends` gives the end of each command in order; a command after them ends with `end`.
 * With `deleteVolumeB`, the other tab also deletes the Volume B after an applied command. With `applyLost`, a command
 * with no answer applies. As on the Server, the tree revision goes up at each applied command, and at the change of
 * another tab that gives a conflict, and a command with the idempotency key of an applied one gets the stored answer. The
 * rename of the other tab has no tree revision of its own: it shows that a tree read came. With `holdChallenge`, that
 * Challenge waits in place of the first one.
 */
async function open(end: End = "applied",
  options: { holdTree?: boolean; failTree?: boolean; ends?: End[]; deleteVolumeB?: boolean; applyLost?: boolean;
    holdChallenge?: number } = {}) {
  const scenario = createBrowserScenario();
  const scope = scenario.project.project_scope;
  let volumes: Volume[] = [
    { volume_id: VOLUME, title: "Volume A", order: "1", chapters: [
      { chapter_id: CHAPTER, title: "A", order: "1" }, { chapter_id: CHAPTER_B, title: "B", order: "2" },
      { chapter_id: CHAPTER_C, title: "C", order: "3" }] },
    { volume_id: VOLUME_B, title: "Volume B", order: "2", chapters: [] },
  ];
  let revision = 3;
  const gate = held();
  const treeGate = held();
  const sent: string[] = [];
  const unexpected: string[] = [];
  let recording = false;
  let commands = 0;
  let challenges = 0;
  let commanded = false;
  let readsAfter = 0;
  // The client read the body of a tree read after a command.
  const readAnswered = held();
  const keys: string[] = [];
  const stored = new Map<string, object>();
  const base = openedChapterRoute(scenario, "3", [], () => undefined);
  const reads: Record<string, () => unknown> = {
    [`GET ${API}/assistance`]: () => ({ ...assistanceFixture, project_scope: scope }),
    [`GET ${API}/skills`]: () => ({ ...skillsFixture, project_scope: scope, skills: [] }),
    [`GET ${API}/manuscript/statistics`]: () => ({ ...statisticsFixture, project_scope: scope }),
    ...Object.fromEntries([CHAPTER, CHAPTER_C].map((id) => [`GET ${API}/chapters/${id}/open-proposals`,
      () => ({ ...openProposalsFixture, project_scope: scope, chapter_id: id, proposals: [] })])),
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    const route = `${method} ${path}`;
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : undefined;
    // The keys of a command and its digest are new for each run, so the record leaves them out.
    const { canonical_command_digest: _digest, idempotency_key: _key, ...shown } = body ?? {};
    for (const [field, value] of Object.entries(shown)) {
      if (typeof value !== "object" || value === null) continue;
      const { correlation_id: _id, ...fields } = value as Record<string, unknown>;
      shown[field] = fields;
    }
    if (recording) sent.push(`${route}${body === undefined ? "" : ` ${JSON.stringify(shown)}`}`);
    if (route === `GET ${API}/manuscript/tree`) {
      const read = volumes;
      if (commanded) readsAfter += 1;
      if (commanded && options.holdTree === true) { options.holdTree = false; treeGate.arrive(); await treeGate.wait; }
      if (commanded && options.failTree === true) throw new TypeError("Failed to fetch");
      const response = jsonResponse({ schema_id: "storyos.query.manuscript-tree.response.v1", correlation_id: CREATED,
        project_scope: scope, tree_revision: String(revision),
        snapshot: { snapshot_id: CREATED, project_scope: scope }, volumes: read });
      if (!commanded) return response;
      const text = response.text.bind(response);
      return Object.assign(response, { text: async () => { const body = await text(); readAnswered.arrive(); return body; } });
    }
    if (route === `POST ${API}/anti-forgery-challenges`) {
      // The open of the Editor Session also asks for a Challenge.
      if (recording) challenges += 1;
      if (recording && challenges === (options.holdChallenge ?? 1)) { gate.arrive(); await gate.wait; }
      return jsonResponse(challenge());
    }
    const command = commandOf(method, path);
    if (command !== undefined) {
      commands += 1;
      commanded = true;
      const ended = options.ends?.[commands - 1] ?? end;
      const given = (Object.values(body ?? {}).find((value) => typeof value === "object") ?? {}) as Input;
      const moves = [...volumes, ...volumes.flatMap((volume) => volume.chapters)]
        .some((item) => idOf(item) === command.id && item.title === given.title);
      const key = String(new Headers(init?.headers).get("idempotency-key"));
      keys.push(`${command.schema} ${key}`);
      const applies = ended === "applied" || ended === "unopened";
      if (!stored.has(key) && (applies || (options.applyLost === true && ended === "no answer"))) {
        volumes = applied(volumes, command, given).map((volume) => ({ ...volume, chapters: volume.chapters.map((chapter) =>
          chapter.chapter_id === CHAPTER_C ? { ...chapter, title: "C2" } : chapter) }))
          .filter((volume) => options.deleteVolumeB !== true || volume.volume_id !== VOLUME_B);
        revision += 1;
        stored.set(key, appliedAnswer(command, given, volumes, revision));
      }
      if (ended === "conflicted") revision += 1;
      return applies ? jsonResponse(stored.get(key)) : answer(command, ended, volumes, moves);
    }
    if (reads[route] !== undefined) return jsonResponse(reads[route]());
    // The switch to a new or another Chapter is not about these tests, so its Chapter read ends it.
    if (route === `GET ${API}/chapters/${CREATED}` || route === `GET ${API}/chapters/${CHAPTER_C}`) {
      return jsonResponse(NOT_FOUND, 404);
    }
    if (end === "unopened" && commanded && route === `GET ${API}`) throw new TypeError("Failed to fetch");
    const response = await base(method, path);
    if (response !== undefined) return response;
    unexpected.push(route);
    return jsonResponse(NOT_FOUND, 404);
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
  let mounted = true;
  const unmount = () => { if (mounted) view.unmount(); mounted = false; };
  cleanup = async () => {
    gate.release(); treeGate.release();
    unmount();
    await closeOpenedChapter(scenario, openDatabases);
    expect(unexpected).toEqual([]);
  };
  const root = loaded.root;
  const tree = () => root.querySelector('nav[aria-label="稿件目录"]')!;
  await expect.poll(() => tree()?.querySelector(`[data-chapter-id="${CHAPTER_C}"]`) != null, { timeout: 15_000 }).toBe(true);
  await expect.poll(() => root.querySelector(MANUSCRIPT_EDITOR_SELECTOR) != null).toBe(true);
  recording = true;
  return {
    root, tree, gate, treeGate, sent, unmount,
    commands: () => commands,
    challenges: () => challenges,
    readsAfter: () => readsAfter,
    /** Waits until the client got the answer of the last tree read. */
    treeRead: () => readAnswered.reached,
    /** The schema and the idempotency key of each command. */
    keys: () => keys,
    /** The titles of the Volumes and the Chapters of the Server. */
    items: () => volumes.flatMap((volume) => [volume.title, ...volume.chapters.map((chapter) => chapter.title)]),
    /** Each Volume of the tree with the titles of its Chapters. */
    outline: () => [...tree().querySelectorAll(":scope > ul > li")].map((volume) => [
      title(volume.querySelector(":scope > .volume-row") ?? volume),
      [...volume.querySelectorAll(":scope > ul > li")].map(title),
    ]),
    sentence: () => tree().querySelector(TREE_SENTENCES)?.textContent ?? root.querySelector('[role="alert"]')?.textContent,
    /** The sentence of each form of the tree. */
    sentences: () => [...tree().querySelectorAll(TREE_SENTENCES)].map((sentence) => sentence.textContent),
    input: () => tree().querySelector<HTMLInputElement>("form input"),
  };
}

type Opened = Awaited<ReturnType<typeof open>>;
const title = (row: Element) => row.querySelector("[data-chapter-title], [data-volume-title]")?.textContent
  ?? `✎${row.querySelector("input")?.value}`;
const click = (root: ParentNode, selector: string) => root.querySelector<HTMLButtonElement>(selector)!.click();
/** The outline after the tree read: another tab renamed the Chapter C. */
const read = (outline: unknown[]) => JSON.parse(JSON.stringify(outline).replaceAll('"C"', '"C2"')) as unknown[];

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
const createChapter = (row: string, placement: string) => async (page: Opened) => {
  await menu(page, row, `[data-chapter-placement="${placement}"]`); await type(page, "New");
};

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
  { name: "a create of a Chapter", act: createChapter(VOLUME_ROW(VOLUME), "append"),
    outline: [["Volume A", ["A", "B", "C", "New"]], ["Volume B", []]] },
  { name: "a create before a Chapter", act: createChapter(CHAPTER_ROW(CHAPTER_B), "before"),
    outline: [["Volume A", ["A", "New", "B", "C"]], ["Volume B", []]] },
  { name: "a create after a Chapter", act: createChapter(CHAPTER_ROW(CHAPTER_B), "after"),
    outline: [["Volume A", ["A", "B", "New", "C"]], ["Volume B", []]] },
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
      const page = await open("applied", { holdTree: true });
      await act(page);
      await page.gate.reached;
      const clicked = page.outline();
      page.gate.release();
      await page.treeGate.reached;
      const answered = page.outline();
      page.treeGate.release();
      await expect.poll(() => page.outline()).toEqual(read(outline));
      expect({ clicked, answered, commands: page.commands() }).toEqual({ clicked: outline, answered: outline, commands: 1 });
    });

  // #2594: the heading above the manuscript and the tab title have the name that the tree shows.
  const namesOf = (page: Opened) => [page.root.querySelector(`${CHAPTER_ROW(CHAPTER)} [data-chapter-title]`)?.textContent,
    page.root.querySelector(".editor-panel h2")?.textContent, document.title.split(" · ")[0]];
  it.each<[End, string]>([["applied", "New"], ["refused", "A"], ["failure", "A"]])(
    "shows one name of the shown Chapter in the tree, the heading, and the tab title when its rename ends %s", async (end, after) => {
      const page = await open(end);
      const names = () => namesOf(page);
      await menu(page, CHAPTER_ROW(CHAPTER), "[data-begin-rename-chapter]");
      await type(page, "New");
      await page.gate.reached;
      expect(names()).toEqual(["New", "New", "New"]);
      page.gate.release();
      if (end === "applied") await expect.poll(() => page.outline()).toEqual([["Volume A", ["New", "B", "C2"]], ["Volume B", []]]);
      else {
        // The row has the form with the typed title until Escape.
        await expect.poll(() => page.sentence()).toBeTruthy();
        await expect.poll(names).toEqual([undefined, after, after]);
        await userEvent.click(page.input()!);
        await userEvent.keyboard("{Escape}");
      }
      await expect.poll(names).toEqual([after, after, after]);
    });

  it("keeps the new name of the shown Chapter in the heading and the tab title during its delete, and after a refusal", async () => {
    const page = await open("applied", { ends: ["applied", "refused"], holdChallenge: 2 });
    await menu(page, CHAPTER_ROW(CHAPTER), "[data-begin-rename-chapter]");
    await type(page, "New");
    await expect.poll(() => page.outline()).toEqual([["Volume A", ["New", "B", "C2"]], ["Volume B", []]]);
    await menu(page, CHAPTER_ROW(CHAPTER), "[data-delete-chapter]");
    click(page.root, `[data-confirm-delete-chapter="${CHAPTER}"]`);
    await page.gate.reached;
    expect(namesOf(page)).toEqual([undefined, "New", "New"]);
    page.gate.release();
    await expect.poll(() => page.sentence()).toBe("无法删除章节。");
    expect(namesOf(page)).toEqual(["New", "New", "New"]);
  });

  // #2308: after the answer of a create of a Volume, the change waits for the tree read that started after the answer.
  // A click on 创建章 of the new Volume during that wait opens the form at once (ADR 0123).
  it("opens the create form of a Chapter at the click while the tree read after a create of a Volume waits", async () => {
    const page = await open("applied", { holdTree: true });
    await action("a create of a Volume").act(page);
    await page.gate.reached;
    page.gate.release();
    await page.treeGate.reached;
    await expect.poll(() => page.root.querySelector(VOLUME_ROW(CREATED_VOLUME)) != null).toBe(true);
    await menu(page, VOLUME_ROW(CREATED_VOLUME), '[data-chapter-placement="append"]');
    const atClick = { form: page.tree().querySelector(`form[data-create-chapter="${CREATED_VOLUME}"]`) != null,
      outline: page.outline() };
    page.treeGate.release();
    await expect.poll(() => page.outline()).toEqual(read([["Volume A", ["A", "B", "C"]], ["Volume B", []], ["New", ["✎"]]]));
    expect({ atClick, commands: page.commands() }).toEqual({ atClick: { form: true,
      outline: [["Volume A", ["A", "B", "C"]], ["Volume B", []], ["New", ["✎"]]] }, commands: 1 });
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

  it.each([
    { name: "Chapter", rows: "li:is([data-new-chapter], [data-chapter-id])", text: "[data-chapter-title]" },
    { name: "Volume", rows: ":scope > ul > li > .volume-row", text: "[data-volume-title]" },
  ])("gives the new row of a $name the place and the look of the row after the answer", async ({ name, rows, text }) => {
    const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
    const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
    document.head.append(styles);
    onTestFinished(() => { styles.remove(); });
    await loaded;
    const page = await open();
    await action(`a create of a ${name}`).act(page);
    await page.gate.reached;
    const look = () => {
      const row = [...page.tree().querySelectorAll(rows)].at(-1)!;
      const shown = row.querySelector<HTMLElement>(text)!;
      return { title: shown.textContent, left: shown.getBoundingClientRect().left,
        height: row.getBoundingClientRect().height, font: getComputedStyle(shown).font };
    };
    const before = look();
    page.gate.release();
    await expect.poll(() => page.tree().querySelector(`[data-chapter-id="${CREATED}"], [data-volume-id="${CREATED_VOLUME}"]`) != null)
      .toBe(true);
    expect(look()).toEqual(before);
  });

  const RENAMED_CHAPTER = [["Volume A", ["A", "✎New", "C"]], ["Volume B", []]];
  const RENAMED_VOLUME = [["Volume A", ["A", "B", "C"]], ["✎New", []]];
  const CREATED_CHAPTER = [["Volume A", ["A", "B", "C", "✎New"]], ["Volume B", []]];
  const CREATED_VOLUME_FORM = [["Volume A", ["A", "B", "C"]], ["Volume B", []], ["✎New", []]];
  const FAILURES: { name: string; end: End; sentence: string; after: unknown[] }[] = [
    { name: "a rename of a Chapter", end: "conflicted", sentence: "目录已改变，请刷新后重试。", after: RENAMED_CHAPTER },
    { name: "a rename of a Chapter", end: "refused", sentence: "无法重命名章节。", after: RENAMED_CHAPTER },
    { name: "a rename of a Chapter", end: "failure", sentence: "重命名未确认，标题已保留。请按 Enter 重试。", after: RENAMED_CHAPTER },
    { name: "a rename of a Chapter", end: "no answer", sentence: "重命名未确认，标题已保留。请按 Enter 重试。", after: RENAMED_CHAPTER },
    { name: "a rename of a Chapter", end: "historical", sentence: HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, after: RENAMED_CHAPTER },
    { name: "a rename of a Volume", end: "refused", sentence: "无法重命名卷。", after: RENAMED_VOLUME },
    { name: "a move up of a Chapter", end: "conflicted", sentence: "目录已改变，请刷新后重试。", after: BEFORE },
    { name: "a move up of a Chapter", end: "refused", sentence: "无法移动章节。", after: BEFORE },
    { name: "a move up of a Volume", end: "refused", sentence: "无法移动卷。", after: BEFORE },
    { name: "a move up of a Volume", end: "failure", sentence: "移动未确认。请重试。", after: BEFORE },
    { name: "a create of a Chapter", end: "conflicted", sentence: "目录已改变，请取消后重新选择位置。", after: CREATED_CHAPTER },
    { name: "a create of a Chapter", end: "refused", sentence: "无法在此位置创建章，请检查目录。", after: CREATED_CHAPTER },
    { name: "a create of a Chapter", end: "failure", sentence: "创建未确认，标题已保留。请按 Enter 重试。", after: CREATED_CHAPTER },
    { name: "a create of a Volume", end: "conflicted", sentence: "目录已改变，请刷新后重试。", after: CREATED_VOLUME_FORM },
    { name: "a create of a Volume", end: "refused", sentence: "无法创建卷，请检查标题。", after: CREATED_VOLUME_FORM },
    { name: "a create of a Volume", end: "no answer", sentence: "创建未确认，标题已保留。请按 Enter 重试。", after: CREATED_VOLUME_FORM },
    { name: "a delete of a Chapter", end: "conflicted", sentence: "无法删除章节。", after: BEFORE },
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

  it("gives back the typed text of a failed rename, and sends the text with no outer spaces", async () => {
    const page = await open("refused");
    await menu(page, CHAPTER_ROW(CHAPTER_B), "[data-begin-rename-chapter]");
    await type(page, "  New ");
    await page.gate.reached;
    expect(page.outline()).toEqual(action("a rename of a Chapter").outline);
    page.gate.release();
    await expect.poll(() => page.sentence()).toBe("无法重命名章节。");
    expect([page.input()?.value, page.sent.filter((entry) => entry.includes('"title":"New"')).length]).toEqual(["  New ", 1]);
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

  it("sends a delete after the end of the composition that is open at its click", async () => {
    const page = await open("refused");
    const editor = page.root.querySelector<HTMLElement>(MANUSCRIPT_EDITOR_SELECTOR)!;
    focusManuscriptEnd(editor, window);
    editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    await action("a delete of a Chapter").act(page);
    await new Promise((resolve) => { requestAnimationFrame(resolve); });
    expect({ outline: page.outline(), sentence: page.sentence(), challenges: page.challenges() })
      .toEqual({ outline: action("a delete of a Chapter").outline, sentence: undefined, challenges: 0 });
    editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
    await page.gate.reached;
    page.gate.release();
    await expect.poll(() => page.sentence()).toBe("无法删除章节。");
  });

  it("shows the blocked page, as before, when the open after an applied delete fails", async () => {
    const page = await open("unopened");
    await action("a delete of a Chapter").act(page);
    await page.gate.reached;
    page.gate.release();
    await expect.poll(() => page.root.querySelector('section[role="alert"] h1')?.textContent).toBe("StoryOS 无法打开项目");
  });

  it("keeps a rename in the tree while the author opens another Chapter, and ends it with the tree read", async () => {
    const page = await open();
    await action("a rename of a Chapter").act(page);
    await page.gate.reached;
    click(page.root, `button[data-chapter-id="${CHAPTER_C}"]`);
    await expect.poll(() => page.sent.includes(`GET ${API}/chapters/${CHAPTER_C}`)).toBe(true);
    expect(page.outline()).toEqual(action("a rename of a Chapter").outline);
    page.gate.release();
    await expect.poll(() => page.outline()).toEqual(read(action("a rename of a Chapter").outline));
    expect(page.commands()).toBe(1);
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
      // One Enter sends the typed title one time, and the close of the form at the click sends nothing.
      page.input()!.focus();
      await userEvent.keyboard("{Enter}");
      await expect.poll(() => page.commands()).toBe(2);
      await expect.poll(() => page.input()?.value).toBe("New");
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect([page.commands(), page.challenges()]).toEqual([2, 2]);
    });

  it.each(ACTIONS)("sends the requests of $name", async ({ name, act }) => {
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

/** The requests from the first command: `C` a Challenge, `T` a tree read, and each command with its tree revision. */
const flow = (page: Opened) => {
  const first = page.sent.findIndex((entry) => entry.startsWith(`POST ${API}/anti-forgery-challenges`));
  return page.sent.slice(first).flatMap((entry) => {
    if (entry.startsWith(`POST ${API}/anti-forgery-challenges`)) return ["C"];
    if (entry === TREE_READ) return ["T"];
    if (entry.startsWith("GET")) return [];
    const [method, path] = entry.split(" ");
    return [`${method} ${path!.split("/").at(-1)} ${/"expected_tree_revision":"([^"]*)"/.exec(entry)?.[1]}`];
  });
};

const createVolumeForm = async (page: Opened) => {
  click(page.root, "[data-add-chapter]");
  await expect.poll(() => document.querySelector("[data-create-volume-action]") != null).toBe(true);
  click(document, "[data-create-volume-action]");
};
const FORMS = {
  chapter: { open: (page: Opened) => menu(page, VOLUME_ROW(VOLUME), '[data-chapter-placement="append"]'),
    row: (title: string) => [["Volume A", ["A", "R", "C", title]], ["Volume B", []]] },
  volume: { open: createVolumeForm, row: (title: string) => [["Volume A", ["A", "R", "C"]], ["Volume B", []], [title, []]] },
};
/** The rename of the Chapter B to `R`, which waits for its Challenge until `gate.release`. */
const renameWaits = async (page: Opened) => {
  await menu(page, CHAPTER_ROW(CHAPTER_B), "[data-begin-rename-chapter]"); await type(page, "R");
  await page.gate.reached;
};

describe("a create form while another change of the tree waits (#2308)", () => {
  it.each([
    { name: "创建章", open: FORMS.chapter.open, form: `form[data-create-chapter="${VOLUME}"]` },
    { name: "在上方创建章", open: (page: Opened) => menu(page, CHAPTER_ROW(CHAPTER_B), '[data-chapter-placement="before"]'),
      form: `form[data-create-chapter="${VOLUME}"]` },
    { name: "在下方创建章", open: (page: Opened) => menu(page, CHAPTER_ROW(CHAPTER_B), '[data-chapter-placement="after"]'),
      form: `form[data-create-chapter="${VOLUME}"]` },
    { name: "创建卷", open: FORMS.volume.open, form: "form[data-create-volume]" },
  ])("opens the form of $name at the click while the tree read after an applied change waits", async ({ open: show, form }) => {
    const page = await open("applied", { holdTree: true });
    await action("a move up of a Chapter").act(page);
    page.gate.release();
    await page.treeGate.reached;
    await expect.poll(() => page.outline()).toEqual([["Volume A", ["A", "C", "B"]], ["Volume B", []]]);
    await show(page);
    const shown = page.tree().querySelector(form) != null;
    page.treeGate.release();
    await expect.poll(() => page.readsAfter()).toBe(1);
    expect({ shown, flow: flow(page) }).toEqual({ shown: true, flow: ["C", "PATCH 018f0000-0000-7001-8000-000000229403 3", "T"] });
  });

  const PATCH = (revision: string) => `PATCH ${CHAPTER_B} ${revision}`;
  const POST = (form: "chapter" | "volume", revision: string) => form === "chapter" ? `POST chapters ${revision}`
    : `POST volumes ${revision}`;
  // The client sends a command again one time after a 503 or no answer, and one more time after the tree read. It tries a
  // failed tree read two more times.
  const RENAMED = (title: string, after: string[]) => [["Volume A", ["A", title, ...after]], ["Volume B", []]];
  it.each([
    { name: "Chapter, applied change and read", form: "chapter", title: "N 0", ends: ["applied", "applied"],
      requests: ["C", PATCH("3"), "T", "C", POST("chapter", "4"), "T"], after: RENAMED("R", ["C2", "N 0"]) },
    { name: "Volume, applied change and read", form: "volume", title: "N 1", ends: ["applied", "applied"],
      requests: ["C", PATCH("3"), "T", "C", POST("volume", "4"), "T"], after: [...RENAMED("R", ["C2"]), ["N 1", []]] },
    { name: "Chapter, applied change, reads fail", form: "chapter", title: "N 2", ends: ["applied", "conflicted"],
      failTree: true, requests: ["C", PATCH("3"), "T", "C", POST("chapter", "4"), "T", "T", "T", "T", "T"],
      sentences: ["目录已改变，请取消后重新选择位置。"], after: RENAMED("R", ["C", "✎N 2"]) },
    { name: "Chapter, conflicted change", form: "chapter", title: "N 3", ends: ["conflicted", "conflicted"],
      requests: ["C", PATCH("3"), "T", "C", POST("chapter", "4"), "T"],
      sentences: ["目录已改变，请刷新后重试。", "目录已改变，请取消后重新选择位置。"], after: RENAMED("✎R", ["C", "✎N 3"]) },
    { name: "Volume, refused change", form: "volume", title: "N 4", ends: ["refused", "applied"],
      requests: ["C", PATCH("3"), "T", "C", POST("volume", "3"), "T"], sentences: ["无法重命名章节。"],
      after: [...RENAMED("✎R", ["C2"]), ["N 4", []]] },
    { name: "Chapter, change with a 503", form: "chapter", title: "N 5", ends: ["failure", "failure", "failure", "applied"],
      requests: ["C", PATCH("3"), PATCH("3"), "T", "C", PATCH("3"), "C", POST("chapter", "3"), "T"],
      sentences: ["重命名未确认，标题已保留。请按 Enter 重试。"], after: RENAMED("✎R", ["C2", "N 5"]) },
    { name: "Volume, change with no answer", form: "volume", title: "N 6", ends: ["no answer", "no answer", "no answer", "applied"],
      requests: ["C", PATCH("3"), PATCH("3"), "T", "C", PATCH("3"), "C", POST("volume", "3"), "T"],
      sentences: ["重命名未确认，标题已保留。请按 Enter 重试。"], after: [...RENAMED("✎R", ["C2"]), ["N 6", []]] },
    { name: "Chapter, change with historical", form: "chapter", title: "N 7", ends: ["historical", "applied"],
      requests: ["C", PATCH("3"), "T", "C", POST("chapter", "3"), "T"], sentences: [HISTORICAL_ACKNOWLEDGEMENT_MESSAGE],
      after: RENAMED("✎R", ["C2", "N 7"]) },
    { name: "Chapter refused after the wait", form: "chapter", title: "N 8", ends: ["applied", "refused"],
      requests: ["C", PATCH("3"), "T", "C", POST("chapter", "4"), "T"], sentences: ["无法在此位置创建章，请检查目录。"],
      after: RENAMED("R", ["C2", "✎N 8"]) },
    { name: "Volume with no answer after the wait", form: "volume", title: "N 9", ends: ["applied", "no answer", "no answer", "no answer"],
      requests: ["C", PATCH("3"), "T", "C", POST("volume", "4"), POST("volume", "4"), "T", "C", POST("volume", "4")],
      sentences: ["创建未确认，标题已保留。请按 Enter 重试。"], after: [...RENAMED("R", ["C2"]), ["✎N 9", []]] },
  ] as { name: string; form: "chapter" | "volume"; title: string; ends: End[]; failTree?: boolean; requests: string[];
    sentences?: string[]; after: unknown[] }[])("shows the row of $name at the submit, and sends it one time at the end of the wait",
    async ({ form, title, ends, failTree, requests, sentences = [], after }) => {
      const page = await open(ends[0], { ends, ...(failTree === true ? { failTree } : {}) });
      await renameWaits(page);
      await FORMS[form].open(page);
      await type(page, title);
      const atSubmit = { outline: page.outline(), commands: page.commands() };
      page.gate.release();
      await expect.poll(() => flow(page), { timeout: 6_000 }).toEqual(requests);
      await expect.poll(() => ({ outline: page.outline(), sentences: page.sentences() }))
        .toEqual({ outline: after, sentences });
      expect(atSubmit).toEqual({ outline: FORMS[form].row(title), commands: 0 });
    });

  it.each([
    { name: "an Escape before the submit closes the form and sends nothing", key: "{Escape}", created: false },
    { name: "a blur with a title is a submit", key: "{Tab}", created: true },
  ])("during the wait, $name", async ({ key, created }) => {
    const page = await open("applied");
    await renameWaits(page);
    await FORMS.chapter.open(page);
    await expect.poll(() => page.input() != null).toBe(true);
    page.input()!.value = "N";
    page.input()!.focus();
    await userEvent.keyboard(key);
    const atKey = page.outline();
    page.gate.release();
    await expect.poll(() => page.readsAfter()).toBe(created ? 2 : 1);
    expect({ atKey, requests: flow(page) }).toEqual(created
      ? { atKey: FORMS.chapter.row("N"), requests: ["C", PATCH("3"), "T", "C", POST("chapter", "4"), "T"] }
      : { atKey: [["Volume A", ["A", "R", "C"]], ["Volume B", []]], requests: ["C", PATCH("3"), "T"] });
  });

  it("sends one time after an Enter, an Escape, and a Tab during the wait, and opens the form of a Volume at the click", async () => {
    const page = await open("applied");
    await renameWaits(page);
    await FORMS.chapter.open(page);
    await expect.poll(() => page.input() != null).toBe(true);
    page.input()!.value = "N";
    page.input()!.focus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Tab}");
    await createVolumeForm(page);
    const atClicks = { outline: page.outline(), volumeForm: page.tree().querySelector("form[data-create-volume]") != null };
    page.gate.release();
    await expect.poll(() => page.readsAfter()).toBe(2);
    expect({ atClicks, requests: flow(page) }).toEqual({ atClicks: { outline: [...FORMS.chapter.row("N"), ["✎", []]], volumeForm: true },
      requests: ["C", PATCH("3"), "T", "C", POST("chapter", "4"), "T"] });
  });

  it("gives the title back at the end of the list when the Volume of the form leaves the tree during the wait", async () => {
    const page = await open("applied", { deleteVolumeB: true, ends: ["applied", "refused"] });
    await action("a move up of a Chapter").act(page);
    await page.gate.reached;
    await menu(page, VOLUME_ROW(VOLUME_B), '[data-chapter-placement="append"]');
    await type(page, "Lost");
    const atSubmit = page.outline();
    page.gate.release();
    await expect.poll(() => page.outline()).toEqual([["Volume A", ["A", "C2", "B"]], ["✎Lost", []]]);
    expect({ atSubmit, sentences: page.sentences() }).toEqual({
      atSubmit: [["Volume A", ["A", "C", "B"]], ["Volume B", ["Lost"]]], sentences: ["无法在此位置创建章，请检查目录。"] });
  });

  // A create that reached the Server and whose answers did not come back keeps its tree revision. A tree read gives a
  // new revision, but an Enter sends the same command again, so the Server creates no second item. The author types in
  // the editor during the create, so the form that comes back has no focus, and no blur sends it before the Enter.
  it.each([
    { form: "chapter" as const, title: "Kept", post: "POST chapters 3" },
    { form: "volume" as const, title: "Kept V", post: "POST volumes 3" },
  ])("sends the same create of a $form again after an unknown result and a later tree read", async ({ form, title, post }) => {
    const page = await open("applied", { ends: ["no answer", "no answer", "no answer", "applied", "applied"], applyLost: true });
    page.gate.release();
    await FORMS[form].open(page);
    await type(page, title);
    focusManuscriptEnd(page.root.querySelector<HTMLElement>(MANUSCRIPT_EDITOR_SELECTOR)!, window);
    await expect.poll(() => page.sentence()).toBe("创建未确认，标题已保留。请按 Enter 重试。");
    await menu(page, CHAPTER_ROW(CHAPTER_B), "[data-begin-rename-chapter]");
    const rename = () => page.tree().querySelector<HTMLInputElement>(`${CHAPTER_ROW(CHAPTER_B)} input`);
    await expect.poll(() => rename() != null).toBe(true);
    rename()!.value = "R";
    rename()!.form!.requestSubmit();
    await expect.poll(() => page.readsAfter()).toBe(2);
    const create = page.tree().querySelector<HTMLInputElement>(`form[data-create-${form}] input`)!;
    expect(create.value).toBe(title);
    create.form!.requestSubmit();
    await expect.poll(() => page.commands()).toBe(5);
    await expect.poll(() => page.readsAfter()).toBe(3);
    const creates = page.keys().filter((entry) => entry.startsWith(`create-${form}`));
    expect({ keys: new Set(creates).size, creates: creates.length, items: page.items().filter((item) => item === title),
      requests: flow(page) }).toEqual({ keys: 1, creates: 4, items: [title],
      requests: ["C", post, post, "T", "C", post, "C", PATCH("4"), "T", "C", post, "T"] });
  });
});

describe("two commands of the tree in the queue of the page (ADR 0164)", () => {
  // On `main` before #2676, the second command sent nothing and showed no sentence.
  it.each(ACTIONS)("shows $name at the press during another command, and sends it after that command", async ({ act, outline }) => {
    const page = await open();
    const renamed = (rows: unknown[]) => JSON.parse(JSON.stringify(rows).replace('"A"', '"A1"')) as unknown[];
    await menu(page, CHAPTER_ROW(CHAPTER), "[data-begin-rename-chapter]");
    await type(page, "A1");
    await page.gate.reached;
    await act(page);
    const atPress = { outline: page.outline(), commands: page.commands() };
    page.gate.release();
    await expect.poll(() => page.commands()).toBe(2);
    await expect.poll(() => page.outline()).toEqual(read(renamed(outline)));
    const sent = flow(page).filter((entry) => entry.length > 1);
    expect({ atPress, sentences: page.sentences(), revisions: sent.map((entry) => entry.split(" ").at(-1)) })
      .toEqual({ atPress: { outline: renamed(outline), commands: 0 }, sentences: [], revisions: ["3", "4"] });
  });

  // The create gives the Chapter C another number before the move goes.
  it("moves a Chapter over the neighbour that the author saw when a create goes before it", async () => {
    const page = await open();
    await createChapter(CHAPTER_ROW(CHAPTER), "before")(page);
    await page.gate.reached;
    await action("a move up of a Chapter").act(page);
    const atPress = page.outline();
    page.gate.release();
    await expect.poll(() => page.commands()).toBe(2);
    await expect.poll(() => page.outline()).toEqual([["Volume A", ["New", "A", "C2", "B"]], ["Volume B", []]]);
    expect({ atPress, orders: page.sent.flatMap((entry) => /"order":"([^"]*)"/.exec(entry)?.[1] ?? []), sentences: page.sentences() })
      .toEqual({ atPress: [["Volume A", ["New", "A", "C", "B"]], ["Volume B", []]], orders: ["3"], sentences: [] });
  });

  it("shows no sentence of a refused move when a later move of the same Chapter is applied", async () => {
    const page = await open("applied", { ends: ["refused"] });
    await action("a move up of a Chapter").act(page);
    await page.gate.reached;
    await action("a move up of a Chapter").act(page);
    const atPress = page.outline();
    page.gate.release();
    await expect.poll(() => page.commands()).toBe(2);
    await expect.poll(() => page.outline()).toEqual([["Volume A", ["C2", "A", "B"]], ["Volume B", []]]);
    expect({ atPress, sentences: page.sentences() }).toEqual({ atPress: [["Volume A", ["C", "A", "B"]], ["Volume B", []]], sentences: [] });
  });
});

describe("the rename of a Chapter in the queue of the page (ADR 0164)", () => {
  const rename = async (page: Opened, id: string, title: string) => {
    await menu(page, CHAPTER_ROW(id), "[data-begin-rename-chapter]"); await type(page, title);
  };
  const PATCH = (id: string, revision: string) => `PATCH ${id} ${revision}`;

  // On `main` before #2675, a rename during another tree command sent nothing and showed no sentence.
  it.each([
    { name: "during the wait for its answer", holds: "answer" },
    { name: "during the tree read after its answer", holds: "read" },
  ])("shows a rename $name of another tree command, and sends it after that command", async ({ holds }) => {
    const page = await open("applied", { holdTree: true });
    await action("a move up of a Chapter").act(page);
    await page.gate.reached;
    if (holds === "read") {
      page.gate.release();
      await page.treeGate.reached;
    }
    await rename(page, CHAPTER_B, "R");
    const atPress = { outline: page.outline(), sentences: page.sentences(), commands: page.commands() };
    page.gate.release();
    page.treeGate.release();
    await expect.poll(() => page.readsAfter()).toBe(2);
    await expect.poll(() => page.outline()).toEqual([["Volume A", ["A", "C2", "R"]], ["Volume B", []]]);
    expect({ atPress, requests: flow(page) }).toEqual({
      atPress: { outline: [["Volume A", ["A", "C", "R"]], ["Volume B", []]], sentences: [], commands: holds === "read" ? 1 : 0 },
      requests: ["C", PATCH(CHAPTER_C, "3"), "T", "C", PATCH(CHAPTER_B, "4"), "T"] });
  });

  it("sends two renames of one Chapter in the order of the presses, and shows the last name at each moment", async () => {
    const page = await open();
    const names = new Set<string>();
    const look = new MutationObserver(() => { names.add(title(page.root.querySelector(CHAPTER_ROW(CHAPTER_B))!)); });
    await rename(page, CHAPTER_B, "R1");
    await page.gate.reached;
    await rename(page, CHAPTER_B, "R2");
    await expect.poll(() => page.outline()).toEqual([["Volume A", ["A", "R2", "C"]], ["Volume B", []]]);
    look.observe(page.tree(), { subtree: true, childList: true, characterData: true });
    page.gate.release();
    await expect.poll(() => page.readsAfter()).toBe(2);
    await expect.poll(() => page.outline()).toEqual([["Volume A", ["A", "R2", "C2"]], ["Volume B", []]]);
    look.disconnect();
    expect({ names: [...names], titles: page.sent.flatMap((entry) => /"title":"([^"]*)"/.exec(entry)?.[1] ?? []),
      items: page.items() }).toEqual({ names: ["R2"], titles: ["R1", "R2"], items: ["Volume A", "A", "R2", "C2", "Volume B"] });
  });

  it("gives a refused rename back with one sentence, and still sends the rename of another Chapter behind it", async () => {
    const page = await open("applied", { ends: ["refused"] });
    await rename(page, CHAPTER_B, "R");
    await page.gate.reached;
    await rename(page, CHAPTER, "S");
    page.gate.release();
    await expect.poll(() => page.outline()).toEqual([["Volume A", ["S", "✎R", "C2"]], ["Volume B", []]]);
    expect({ sentences: page.sentences(), items: page.items(), commands: page.commands() })
      .toEqual({ sentences: ["无法重命名章节。"], items: ["Volume A", "S", "B", "C2", "Volume B"], commands: 2 });
  });

  it("shows no sentence when a refused rename leaves the Chapter with the name that the author gave back", async () => {
    const page = await open("applied", { ends: ["refused"] });
    await rename(page, CHAPTER_B, "R");
    await page.gate.reached;
    await rename(page, CHAPTER_B, "B");
    page.gate.release();
    await expect.poll(() => page.readsAfter()).toBe(2);
    await expect.poll(() => page.outline()).toEqual([["Volume A", ["A", "B", "C"]], ["Volume B", []]]);
    expect({ sentences: page.sentences(), commands: page.commands() }).toEqual({ sentences: [], commands: 1 });
  });

  it("sends the same rename at an Enter after no answer at all, and sends a second title with a new key", async () => {
    const page = await open("applied", { ends: ["no answer", "no answer"], applyLost: true, failTree: true });
    await rename(page, CHAPTER_B, "R");
    page.gate.release();
    await expect.poll(() => page.sentences(), { timeout: 5_000 }).toEqual(["重命名未确认，标题已保留。请按 Enter 重试。"]);
    page.input()!.form!.requestSubmit();
    await expect.poll(() => page.commands()).toBe(3);
    await expect.poll(() => page.outline()).toEqual([["Volume A", ["A", "R", "C"]], ["Volume B", []]]);
    expect({ sentences: page.sentences(), keys: new Set(page.keys()).size }).toEqual({ sentences: [], keys: 1 });
    await rename(page, CHAPTER_B, "S");
    await expect.poll(() => page.commands()).toBe(4);
    expect(new Set(page.keys()).size).toBe(2);
  });

  it.each([
    { name: "the second answer arrives", ends: ["no answer"], commands: 2 },
    { name: "the answer after the tree read arrives", ends: ["no answer", "no answer"], commands: 3 },
    { name: "no answer arrives, and the tree read shows the name", ends: ["no answer", "no answer", "no answer"], commands: 3 },
  ] as { name: string; ends: End[]; commands: number }[])("sends a rename with no answer again with the same key, and shows no sentence when $name", async ({ ends, commands }) => {
    const page = await open("applied", { ends, applyLost: true });
    await rename(page, CHAPTER_B, "R");
    page.gate.release();
    await expect.poll(() => page.outline()).toEqual([["Volume A", ["A", "R", "C2"]], ["Volume B", []]]);
    expect({ sentences: page.sentences(), commands: page.commands(), keys: new Set(page.keys()).size, titles: page.items()[2] })
      .toEqual({ sentences: [], commands, keys: 1, titles: "R" });
  });
});

const TREE_READ = `GET ${API}/manuscript/tree`;
const ENVELOPE = { client_contract_revision: "storyos.web-client.release-1.v3",
  security_policy_revision: "storyos.web-security-policy.release-1.v1" };
/** The Challenge and the command of one tree command, on the tree revision `3`. */
const sentCommand = (method: string, route: string, path: string, schema: string, input: Record<string, unknown>) => [
  `POST ${API}/anti-forgery-challenges ${JSON.stringify({ method, route_template: `/api/v1/projects/{project_id}/${route}`,
    command_schema: `storyos.command.${schema}.request.v1` })}`,
  `${method} ${API}/${path} ${JSON.stringify({ command_schema: `storyos.command.${schema}.request.v1`,
    [`${schema.replace("-", "_")}_input`]: { ...input, expected_tree_revision: "3", ...ENVELOPE } })}`,
];
const update = (item: "chapter" | "volume", id: string, title: string, order: string) => [...sentCommand("PATCH",
  `${item}s/{${item}_id}`, `${item}s/${id}`, `update-${item}`, { title, order }), TREE_READ];
const created = (input: Record<string, unknown>) => [...sentCommand("POST", "volumes/{volume_id}/chapters",
  `volumes/${VOLUME}/chapters`, "create-chapter", input), TREE_READ];
const REQUESTS: Record<string, string[]> = {
  "a rename of a Chapter": update("chapter", CHAPTER_B, "New", "2"),
  "a rename of a Volume": update("volume", VOLUME_B, "New", "2"),
  "a move up of a Chapter": update("chapter", CHAPTER_C, "C", "2"),
  "a move down of a Chapter": update("chapter", CHAPTER, "A", "2"),
  "a move up of a Volume": update("volume", VOLUME_B, "Volume B", "1"),
  "a move down of a Volume": update("volume", VOLUME, "Volume A", "2"),
  "a create of a Chapter": created({ title: "New" }),
  "a create before a Chapter": created({ title: "New", placement: { kind: "before", chapter_id: CHAPTER_B } }),
  "a create after a Chapter": created({ title: "New", placement: { kind: "after", chapter_id: CHAPTER_B } }),
  "a create of a Volume": [...sentCommand("POST", "volumes", "volumes", "create-volume", { title: "New" }), TREE_READ],
  "a delete of a Chapter": [...sentCommand("DELETE", "chapters/{chapter_id}", `chapters/${CHAPTER_B}`,
    "delete-chapter", {}), TREE_READ],
  "a delete of a Volume": [...sentCommand("DELETE", "volumes/{volume_id}", `volumes/${VOLUME_B}`,
    "delete-volume", {}), TREE_READ],
};
