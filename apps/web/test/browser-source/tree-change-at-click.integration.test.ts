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
  closeOpenedChapter,
  historicalProblem,
  openedChapterRoute,
  VOLUME,
} from "./historical-acknowledgement-fixture.ts";
import { CHAPTER, PROJECT, createBrowserScenario, deleteJournal, jsonResponse, trackDatabase, noConversations } from "./scenario.ts";

// The tree shows each change of the author at the click, and a failure shows the tree from before the click with one
// sentence (ADR 0123, #2294). Each test holds its command while it reads the tree.

const CHAPTER_B = "018f0000-0000-7001-8000-000000229402";
const CHAPTER_C = "018f0000-0000-7001-8000-000000229403";
const READ_ID = "018f0000-0000-7001-8000-000000229404";
const VOLUME_B = "018f0000-0000-7001-8000-000000229405";
const API = `/api/v1/projects/${PROJECT}`;
const NOT_FOUND = { schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." };

type Chapter = { chapter_id: string; title: string; order: string };
type Volume = { volume_id: string; title: string; order: string; chapters: Chapter[] };
type End = "applied" | "conflicted" | "refused" | "failure" | "no answer" | "historical" | "unopened";
type Input = { title?: string; order?: string; placement?: { kind: "before" | "after"; chapter_id: string };
  identity?: { chapter_id: string; first_block_id: string }; volume_id?: string; expected_tree_revision?: string };
type Command = { schema: string; id: string };

function held() {
  let release!: () => void, arrive!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const reached = new Promise<void>((resolve) => { arrive = resolve; });
  return { reached, release, arrive, wait };
}

const numbered = <Item extends { order: string }>(items: Item[]) => items.map((item, index) => ({ ...item, order: String(index + 1) }));
const idOf = (item: Volume | Chapter) => "chapter_id" in item ? item.chapter_id : item.volume_id;
const idsOf = (volumes: Volume[]) => volumes.flatMap((volume) => [volume, ...volume.chapters].map(idOf));

function commandOf(method: string, path: string, volumes: Volume[]): Command | undefined {
  const sub = path.slice(API.length);
  const chapter = [CHAPTER, CHAPTER_B, CHAPTER_C, ...idsOf(volumes)].find((id) => sub === `/chapters/${id}`);
  const volume = [VOLUME, VOLUME_B, ...idsOf(volumes)].find((id) => sub === `/volumes/${id}`);
  if (method === "PATCH" && chapter !== undefined) return { schema: "update-chapter", id: chapter };
  if (method === "PATCH" && volume !== undefined) return { schema: "update-volume", id: volume };
  if (method === "DELETE" && chapter !== undefined) return { schema: "delete-chapter", id: chapter };
  if (method === "DELETE" && volume !== undefined) return { schema: "delete-volume", id: volume };
  const parent = [VOLUME, VOLUME_B, ...idsOf(volumes)].find((id) => sub === `/volumes/${id}/chapters`);
  if (method === "POST" && parent !== undefined) return { schema: "create-chapter", id: parent };
  if (method === "POST" && sub === "/volumes") return { schema: "create-volume", id: "" };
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
  if (schema === "create-volume") return numbered([...volumes, { volume_id: input.volume_id!, title: input.title!, order: "", chapters: [] }]);
  if (schema === "update-volume") return move(volumes);
  if (schema === "update-chapter" && input.volume_id !== undefined) {
    const chapter = { ...volumes.flatMap((volume) => volume.chapters).find((item) => idOf(item) === id)!, title: input.title! };
    return volumes.map((volume) => {
      const rest = volume.chapters.filter((item) => idOf(item) !== id);
      if (volume.volume_id === input.volume_id) rest.splice(Number(input.order) - 1, 0, chapter);
      return { ...volume, chapters: numbered(rest) };
    });
  }
  if (schema === "update-chapter") return volumes.map((volume) => ({ ...volume, chapters: move(volume.chapters) }));
  return volumes.map((volume) => {
    if (volume.volume_id !== id) return volume;
    const next = [...volume.chapters];
    const near = next.findIndex((chapter) => chapter.chapter_id === input.placement?.chapter_id);
    next.splice(near < 0 ? next.length : input.placement?.kind === "after" ? near + 1 : near, 0,
      { chapter_id: input.identity!.chapter_id, title: input.title!, order: "" });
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
  const order = (id: string | undefined) => volumes.flatMap((volume) => [volume, ...volume.chapters]).find((item) => idOf(item) === id)?.order;
  const effect = {
    "update-chapter": { ...updateChapterFixture.effect, chapter_id: command.id, title: input.title, order: input.order },
    "update-volume": { ...updateVolumeFixture.effect, volume_id: command.id, title: input.title, order: input.order },
    "create-chapter": { ...createChapterFixture.effect, chapter_id: input.identity?.chapter_id, volume_id: command.id, title: input.title,
      order: order(input.identity?.chapter_id), current_chapter_id: CHAPTER },
    "create-volume": { ...createVolumeFixture.effect, volume_id: input.volume_id, title: input.title, order: order(input.volume_id) },
    "delete-chapter": { ...deleteChapterFixture.effect, chapter_id: command.id, volume_id: VOLUME },
    "delete-volume": { ...deleteVolumeFixture.effect, volume_id: command.id },
  }[command.schema];
  // As on the Server, each applied command has an Author Action, and its answer has the Current Chapter after it.
  const [first] = volumes.flatMap((volume) => volume.chapters.map((chapter) => chapter.chapter_id))
    .sort((one, other) => Number(other === CHAPTER) - Number(one === CHAPTER));
  const open = first === undefined ? { kind: "empty" } : { kind: "current_chapter", current_chapter_id: first };
  return { project: { ...deleteChapterFixture.project, open }, receipt: { ...updateChapterFixture.receipt, author_action_sequence: String(revision) }, effect: { ...effect, tree_revision: String(revision) } };
}

const TREE_SENTENCES = "[data-rename-chapter-error], [data-rename-volume-error], [data-create-chapter-error], [data-create-volume-error]";
let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

/**
 * Opens the Chapter `A` in a tree of the Volume `A` (Chapters A, B, C) and the Volume `B` with no Chapter. Each command
 * ends with `end`, and an applied one is followed by a rename of the Chapter C to `C2` in another tab. The first
 * command waits for `gate.release` before the Server reads it. `holdTree` holds the first tree read after the first command, and with `failTree`
 * each tree read after it fails. `ends` gives the end of each command in order; a command after them ends with `end`.
 * With `deleteVolumeB`, the other tab also deletes the Volume B after an applied command. With `applyLost`, a command
 * with no answer applies. As on the Server, the tree revision goes up at each applied command, and at the change of
 * another tab that gives a conflict, and a command with the idempotency key of an applied one gets the stored answer. The
 * rename of the other tab has no tree revision of its own: it shows that a tree read came. With `holdIntent`, the
 * command of that number waits in place of the first one. A command that the page sends again waits no second time. With
 * `holdOpen`, the open of a new Chapter waits for `treeGate.release`.
 */
async function open(end: End = "applied",
  options: { holdTree?: boolean; failTree?: boolean; ends?: End[]; deleteVolumeB?: boolean; applyLost?: boolean;
    holdIntent?: number; holdOpen?: boolean } = {}) {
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
  // The idempotency key of each command, at its arrival.
  const intents = new Set<string>();
  let commanded = false;
  let readsAfter = 0;
  // The client read the body of a tree read after a command.
  const readAnswered = held();
  const keys: string[] = [];
  const stored = new Map<string, object>();
  const base = openedChapterRoute(scenario, "3", [], () => undefined);
  const reads: Record<string, () => unknown> = {
    [`GET ${API}/assistance`]: () => ({ ...assistanceFixture, project_scope: scope }),
    [`GET ${API}/conversations`]: () => noConversations(scope),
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
      // The page makes the ids of a new item.
      shown[field] = { ...fields, ..."identity" in fields ? { identity: Object.keys(fields.identity as object) }
        : "volume_id" in fields && !("order" in fields) ? { volume_id: "new" } : {} };
    }
    if (recording) sent.push(`${route}${body === undefined ? "" : ` ${JSON.stringify(shown)}`}`);
    if (route === `GET ${API}/manuscript/tree`) {
      const read = volumes;
      if (commanded) readsAfter += 1;
      if (commanded && options.holdTree === true) { options.holdTree = false; treeGate.arrive(); await treeGate.wait; }
      if (commanded && options.failTree === true) throw new TypeError("Failed to fetch");
      const response = jsonResponse({ schema_id: "storyos.query.manuscript-tree.response.v1", correlation_id: READ_ID,
        project_scope: scope, tree_revision: String(revision),
        snapshot: { snapshot_id: READ_ID, project_scope: scope }, volumes: read });
      if (!commanded) return response;
      const text = response.text.bind(response);
      return Object.assign(response, { text: async () => { const body = await text(); readAnswered.arrive(); return body; } });
    }
    const command = commandOf(method, path, volumes);
    if (command !== undefined) {
      const key = String(new Headers(init?.headers).get("idempotency-key"));
      if (!intents.has(key)) {
        intents.add(key);
        if (intents.size === (options.holdIntent ?? 1)) { gate.arrive(); await gate.wait; }
      }
      commands += 1;
      commanded = true;
      const ended = options.ends?.[commands - 1] ?? end;
      const given = (Object.values(body ?? {}).find((value) => typeof value === "object") ?? {}) as Input;
      const moves = [...volumes, ...volumes.flatMap((volume) => volume.chapters)]
        .some((item) => idOf(item) === command.id && item.title === given.title);
      keys.push(`${command.schema} ${key}`);
      const applies = ended === "applied" || ended === "unopened";
      // The Server refuses an id that the Project has.
      if (!stored.has(key) && command.schema.startsWith("create") && idsOf(volumes).includes((given.identity?.chapter_id ?? given.volume_id)!)) {
        return jsonResponse({ schema_id: "storyos.problem.v1", code: "identity_exists", message: "no" }, 409);
      }
      // As on the Server, a command on an earlier tree revision changes nothing.
      const stale = !stored.has(key) && given.expected_tree_revision !== String(revision);
      if (!stored.has(key) && !stale && (applies || (options.applyLost === true && ended === "no answer"))) {
        volumes = applied(volumes, command, given).map((volume) => ({ ...volume, chapters: volume.chapters.map((chapter) =>
          chapter.chapter_id === CHAPTER_C ? { ...chapter, title: "C2" } : chapter) }))
          .filter((volume) => options.deleteVolumeB !== true || volume.volume_id !== VOLUME_B);
        revision += 1;
        stored.set(key, appliedAnswer(command, given, volumes, revision));
      }
      if (ended === "conflicted") revision += 1;
      return applies && stale ? answer(command, "conflicted", volumes, moves) : applies ? jsonResponse(stored.get(key)) : answer(command, ended, volumes, moves);
    }
    if (reads[route] !== undefined) return jsonResponse(reads[route]());
    // The switch to a new or another Chapter is not about these tests, so its Chapter read ends it.
    if (idsOf(volumes).some((id) => ![CHAPTER, CHAPTER_B].includes(id) && route === `GET ${API}/chapters/${id}`) || route === `GET ${API}/chapters/${CHAPTER_C}`) {
      if (options.holdOpen === true) await treeGate.wait;
      return jsonResponse(NOT_FOUND, 404);
    }
    if (end === "unopened" && commanded && [`GET ${API}`, `GET ${API}/chapters/${CHAPTER_B}`].includes(route)) throw new TypeError("Failed to fetch");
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
    /** Each later tree read gets its answer. */
    endFailTree: () => { options.failTree = false; },
    commands: () => commands,
    /** The number of commands that the page started, each one time. */
    intents: () => intents.size,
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
/** A delete reads no tree after its answer (#2676). */
const isDelete = (name: string) => name.startsWith("a delete");
/** The page after a command and `name` behind it. The tree read of the first command ends after a delete, so the queue drops it. */
const settles = async (name: string, page: Opened, outline: unknown[]) => {
  await expect.poll(() => page.commands()).toBe(2);
  if (!isDelete(name)) return expect.poll(() => page.outline()).toEqual(read(outline));
  await expect.poll(() => page.tree().getAttribute("aria-busy")).toBeNull();
  page.treeGate.release();
  await page.treeRead();
  for (let frame = 0; frame < 5; frame += 1) await new Promise((resolve) => { requestAnimationFrame(resolve); });
  expect(page.outline()).toEqual(outline);
};

async function menu(page: Opened, row: string, action: string) {
  click(page.root, `${row} [data-chapter-menu], ${row} [data-create-chapter-menu]`);
  await expect.poll(() => document.querySelector(action) != null).toBe(true);
  click(document, action);
}

/** Clicks the row of the second card of 移到其他卷 that `volume` selects. */
async function moveToVolume(page: Opened, row: string, volume = `[data-move-to-volume="${VOLUME_B}"]`) {
  await menu(page, row, '[data-chapter-move="volume"]');
  await expect.poll(() => document.querySelector(volume) != null).toBe(true);
  click(document, volume);
}

async function type(page: Opened, title: string) {
  await expect.poll(() => page.input() != null).toBe(true);
  const input = page.input()!;
  input.value = title;
  input.form!.requestSubmit();
}

const NEW_ROW = `li[data-volume-id="${VOLUME}"] li[data-chapter-id]:last-child`;
const CHAPTER_ROW = (id: string) => `li[data-chapter-id="${id}"]`;
const VOLUME_ROW = (id: string) => `li[data-volume-id="${id}"] > .volume-row`;
const NEW_VOLUME_ROW = "li[data-volume-id]:last-child > .volume-row";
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
  { name: "a move of a Chapter to another Volume", act: (page) => moveToVolume(page, CHAPTER_ROW(CHAPTER_B)),
    outline: [["Volume A", ["A", "C"]], ["Volume B", ["B"]]] },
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
  it.each(ACTIONS.filter(({ name }) => !isDelete(name)))("shows $name at the click, before the answer of its command, and after the tree read",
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

  it.each(ACTIONS.filter(({ name }) => isDelete(name)))("shows $name at the click and after its answer, with the same editor and no read of the tree",
    async ({ name, act, outline }) => {
      const page = await open();
      const editor = page.root.querySelector(MANUSCRIPT_EDITOR_SELECTOR);
      await act(page);
      await page.gate.reached;
      const clicked = page.outline();
      page.gate.release();
      await expect.poll(() => page.commands()).toBe(1);
      await expect.poll(() => page.tree().getAttribute("aria-busy")).toBeNull();
      expect({ clicked, answered: page.outline(), editor: page.root.querySelector(MANUSCRIPT_EDITOR_SELECTOR) === editor, sent: page.sent })
        .toEqual({ clicked: outline, answered: outline, editor: true, sent: [...REQUESTS[name]!, `GET ${API}/manuscript/statistics`] });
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
    const page = await open("applied", { ends: ["applied", "refused"], holdIntent: 2 });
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
    await menu(page, NEW_VOLUME_ROW, '[data-chapter-placement="append"]');
    const atClick = { form: page.tree().querySelector("li:last-child > ul > li > form[data-create-chapter]") != null,
      outline: page.outline() };
    page.treeGate.release();
    await expect.poll(() => page.outline()).toEqual(read([["Volume A", ["A", "B", "C"]], ["Volume B", []], ["New", ["✎"]]]));
    expect({ atClick, commands: page.commands() }).toEqual({ atClick: { form: true,
      outline: [["Volume A", ["A", "B", "C"]], ["Volume B", []], ["New", ["✎"]]] }, commands: 1 });
  });

  it.each([
    { name: "Chapter", rows: "li[data-chapter-id]", text: "[data-chapter-title]" },
    { name: "Volume", rows: ":scope > ul > li > .volume-row", text: "[data-volume-title]" },
  ])("gives the new row of a $name the place and the look of the row after the answer", async ({ name, rows, text }) => {
    const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
    const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
    document.head.append(styles);
    onTestFinished(() => { styles.remove(); });
    await loaded;
    // A failed open would take the mark of the open Chapter away from the row.
    const page = await open("applied", { holdOpen: true });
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
    await expect.poll(() => page.tree().getAttribute("aria-busy")).toBeNull();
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
    { name: "a move of a Chapter to another Volume", end: "conflicted", sentence: "目录已改变，请刷新后重试。", after: BEFORE },
    { name: "a move of a Chapter to another Volume", end: "refused", sentence: "无法移动章节。", after: BEFORE },
    { name: "a move of a Chapter to another Volume", end: "failure", sentence: "移动未确认。请重试。", after: BEFORE },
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

  it("opens the Volume that the author closed after a move, when the Server refuses the move", async () => {
    const page = await open("refused");
    await action("a move of a Chapter to another Volume").act(page);
    await page.gate.reached;
    click(page.root, `[data-volume-expand="${VOLUME}"]`);
    const expanded = () => page.root.querySelector(`[data-volume-expand="${VOLUME}"]`)?.getAttribute("aria-expanded");
    await expect.poll(expanded).toBe("false");
    page.gate.release();
    await expect.poll(() => page.sentence()).toBe("无法移动章节。");
    expect([expanded(), page.outline()]).toEqual(["true", BEFORE]);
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

  it.each([["a Chapter", CHAPTER_ROW(CHAPTER_B), "[data-begin-rename-chapter]", "无法重命名章节。"],
    ["a Volume", VOLUME_ROW(VOLUME_B), "[data-begin-rename-volume]", "无法重命名卷。"]] as const)(
    "selects the old title at 重命名 of %s, and nothing when the typed title comes back", async (_name, row, action, sentence) => {
      const page = await open("refused");
      await menu(page, row, action);
      await expect.poll(() => document.activeElement === page.input() && page.input() !== null).toBe(true);
      await userEvent.keyboard("New{Enter}");
      await page.gate.reached;
      page.gate.release();
      await expect.poll(() => page.sentence()).toBe(sentence);
      const input = page.input()!;
      expect([input.value, input.selectionEnd! - input.selectionStart!, page.sent.filter((entry) => entry.includes('"title":"New"')).length])
        .toEqual(["New", 0, 1]);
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
    expect({ outline: page.outline(), sentence: page.sentence(), intents: page.intents() })
      .toEqual({ outline: action("a delete of a Chapter").outline, sentence: undefined, intents: 0 });
    editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
    await page.gate.reached;
    page.gate.release();
    await expect.poll(() => page.sentence()).toBe("无法删除章节。");
  });

  it("shows the blocked page, as before, when the open after an applied delete of the open Chapter fails", async () => {
    const page = await open("unopened");
    await menu(page, CHAPTER_ROW(CHAPTER), "[data-delete-chapter]");
    click(page.root, `[data-confirm-delete-chapter="${CHAPTER}"]`);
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
      expect([page.commands(), page.intents()]).toEqual([2, 2]);
    });

  it.each(ACTIONS.filter(({ name }) => !isDelete(name)))("sends the requests of $name", async ({ name, act }) => {
    const page = await open();
    page.gate.release();
    await act(page);
    await expect.poll(() => page.readsAfter()).toBe(1);
    // The record stops at the command and its tree read.
    const command = page.sent.findIndex((entry) => /^(PATCH|POST|DELETE) [^ ]*\/(chapters|volumes)/.test(entry));
    const read = page.sent.findIndex((entry, index) => index > command && entry === TREE_READ);
    expect([...page.sent.slice(0, command + 1), page.sent[read]]).toEqual(REQUESTS[name]);
  });
});

/** The requests from the first command: `T` a tree read, and each command with its tree revision. */
const flow = (page: Opened) => {
  const first = page.sent.findIndex((entry) => !entry.startsWith("GET"));
  return page.sent.slice(first).flatMap((entry) => {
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
/** The rename of the Chapter B to `R`, which waits until `gate.release`. */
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
    expect({ shown, flow: flow(page) }).toEqual({ shown: true, flow: ["PATCH 018f0000-0000-7001-8000-000000229403 3", "T"] });
  });

  const PATCH = (revision: string) => `PATCH ${CHAPTER_B} ${revision}`;
  const POST = (form: "chapter" | "volume", revision: string) => form === "chapter" ? `POST chapters ${revision}`
    : `POST volumes ${revision}`;
  // The client sends a command again one time after a 503 or no answer, and one more time after the tree read. It tries a
  // failed tree read two more times.
  const RENAMED = (title: string, after: string[]) => [["Volume A", ["A", title, ...after]], ["Volume B", []]];
  it.each([
    { name: "Chapter, applied change and read", form: "chapter", title: "N 0", ends: ["applied", "applied"],
      requests: [PATCH("3"), "T", POST("chapter", "4"), "T"], after: RENAMED("R", ["C2", "N 0"]) },
    { name: "Volume, applied change and read", form: "volume", title: "N 1", ends: ["applied", "applied"],
      requests: [PATCH("3"), "T", POST("volume", "4"), "T"], after: [...RENAMED("R", ["C2"]), ["N 1", []]] },
    { name: "Chapter, applied change, reads fail", form: "chapter", title: "N 2", ends: ["applied", "conflicted"],
      failTree: true, requests: [PATCH("3"), "T", POST("chapter", "4"), "T", "T", "T", "T", "T"],
      sentences: ["目录已改变，请取消后重新选择位置。"], after: RENAMED("R", ["C", "✎N 2"]) },
    { name: "Chapter, conflicted change", form: "chapter", title: "N 3", ends: ["conflicted", "conflicted"],
      requests: [PATCH("3"), "T", POST("chapter", "4"), "T"],
      sentences: ["目录已改变，请刷新后重试。", "目录已改变，请取消后重新选择位置。"], after: RENAMED("✎R", ["C", "✎N 3"]) },
    { name: "Volume, refused change", form: "volume", title: "N 4", ends: ["refused", "applied"],
      requests: [PATCH("3"), "T", POST("volume", "3"), "T"], sentences: ["无法重命名章节。"],
      after: [...RENAMED("✎R", ["C2"]), ["N 4", []]] },
    { name: "Chapter, change with a 503", form: "chapter", title: "N 5", ends: ["failure", "failure", "failure", "applied"],
      requests: [PATCH("3"), PATCH("3"), "T", PATCH("3"), POST("chapter", "3"), "T"],
      sentences: ["重命名未确认，标题已保留。请按 Enter 重试。"], after: RENAMED("✎R", ["C2", "N 5"]) },
    { name: "Volume, change with no answer", form: "volume", title: "N 6", ends: ["no answer", "no answer", "no answer", "applied"],
      requests: [PATCH("3"), PATCH("3"), "T", PATCH("3"), POST("volume", "3"), "T"],
      sentences: ["重命名未确认，标题已保留。请按 Enter 重试。"], after: [...RENAMED("✎R", ["C2"]), ["N 6", []]] },
    { name: "Chapter, change with historical", form: "chapter", title: "N 7", ends: ["historical", "applied"],
      requests: [PATCH("3"), "T", POST("chapter", "3"), "T"], sentences: [HISTORICAL_ACKNOWLEDGEMENT_MESSAGE],
      after: RENAMED("✎R", ["C2", "N 7"]) },
    { name: "Chapter refused after the wait", form: "chapter", title: "N 8", ends: ["applied", "refused"],
      requests: [PATCH("3"), "T", POST("chapter", "4"), "T"], sentences: ["无法在此位置创建章，请检查目录。"],
      after: RENAMED("R", ["C2", "✎N 8"]) },
    { name: "Volume with no answer after the wait", form: "volume", title: "N 9", ends: ["applied", "no answer", "no answer", "no answer"],
      requests: [PATCH("3"), "T", POST("volume", "4"), POST("volume", "4"), "T", POST("volume", "4")],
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
      ? { atKey: FORMS.chapter.row("N"), requests: [PATCH("3"), "T", POST("chapter", "4"), "T"] }
      : { atKey: [["Volume A", ["A", "R", "C"]], ["Volume B", []]], requests: [PATCH("3"), "T"] });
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
      requests: [PATCH("3"), "T", POST("chapter", "4"), "T"] });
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

  // The page knows the id of the item, so a tree read tells that the create applied.
  it.each([
    { form: "chapter" as const, failTree: false }, { form: "volume" as const, failTree: false },
    { form: "chapter" as const, failTree: true }, { form: "volume" as const, failTree: true },
  ])("shows a new $form one time when each answer of its create is lost, with no tree read: $failTree", async ({ form, failTree }) => {
    const page = await open("applied", { ends: ["no answer", "no answer", ...failTree ? [] : ["no answer" as const]], applyLost: true, failTree });
    page.gate.release();
    await FORMS[form].open(page);
    await type(page, "Kept");
    if (failTree) {
      await expect.poll(() => page.sentence(), { timeout: 6_000 }).toBe("创建未确认，标题已保留。请按 Enter 重试。");
      page.input()!.form!.requestSubmit();
    }
    await expect.poll(() => page.commands()).toBe(3);
    await expect.poll(() => page.tree().getAttribute("aria-busy")).toBeNull();
    // The Server refuses the id with another key, so the stored answer of the same request gives the item.
    expect({ keys: new Set(page.keys()).size, items: page.items().filter((item) => item === "Kept"),
      rows: page.outline().flat(2).filter((row) => row === "Kept"), form: page.input(), sentences: page.sentences() })
      .toEqual({ keys: 1, items: ["Kept"], rows: ["Kept"], form: null, sentences: [] });
  });

  it.each([
    { form: "chapter" as const, sentence: "目录已改变，请取消后重新选择位置。" }, { form: "volume" as const, sentence: "目录已改变，请刷新后重试。" },
  ])("creates another $form after another title in the form of a lost create, with one more Enter", async ({ form, sentence }) => {
    const page = await open("applied", { ends: ["no answer", "no answer"], applyLost: true, failTree: true });
    page.gate.release();
    await FORMS[form].open(page);
    await type(page, "First");
    await expect.poll(() => page.sentence(), { timeout: 6_000 }).toBe("创建未确认，标题已保留。请按 Enter 重试。");
    page.endFailTree();
    await type(page, "Second");
    // The Server has the first create, so the page has an earlier tree revision.
    await expect.poll(() => page.sentence()).toBe(sentence);
    const conflicted = page.outline().flat(2).filter((row) => row === "First" || row === "✎Second");
    page.input()!.form!.requestSubmit();
    await expect.poll(() => page.outline().flat(2)).toContain("Second");
    await expect.poll(() => page.tree().getAttribute("aria-busy")).toBeNull();
    expect({ conflicted, keys: new Set(page.keys()).size, items: page.items().filter((item) => ["First", "Second"].includes(item)), sentences: page.sentences() })
      .toEqual({ conflicted: ["First", "✎Second"], keys: 3, items: ["First", "Second"], sentences: [] });
  });

  it("closes the form of a lost create for good when a later tree read shows the Chapter", async () => {
    const page = await open("applied", { ends: ["no answer", "no answer"], applyLost: true, failTree: true });
    page.gate.release();
    await FORMS.chapter.open(page);
    await type(page, "Kept");
    // The author writes on, so the form does not take the focus, and no blur sends it again.
    focusManuscriptEnd(page.root.querySelector<HTMLElement>(MANUSCRIPT_EDITOR_SELECTOR)!, window);
    await expect.poll(() => page.sentence(), { timeout: 6_000 }).toBe("创建未确认，标题已保留。请按 Enter 重试。");
    const sends = page.commands();
    page.endFailTree();
    // The conflict of the rename reads the tree.
    await menu(page, VOLUME_ROW(VOLUME_B), "[data-begin-rename-volume]");
    const rename = page.tree().querySelector<HTMLInputElement>('form[data-rename-volume] input')!;
    rename.value = "V";
    rename.form!.requestSubmit();
    await expect.poll(() => page.outline().flat(2)).toContain("Kept");
    const atRead = page.tree().querySelector("form[data-create-chapter]");
    await menu(page, NEW_ROW, "[data-delete-chapter]");
    click(page.root, `${NEW_ROW} [data-confirm-delete-chapter]`);
    await expect.poll(() => page.items()).not.toContain("Kept");
    await expect.poll(() => page.tree().getAttribute("aria-busy")).toBeNull();
    expect({ atRead, form: page.tree().querySelector("form[data-create-chapter]"), sends }).toEqual({ atRead: null, form: null, sends: 2 });
  });
});

describe("two commands of the tree in the queue of the page (ADR 0164)", () => {
  // On `main` before #2676, the second command sent nothing and showed no sentence.
  it.each(ACTIONS)("shows $name at the press during another command, and sends it after that command", async ({ name, act, outline }) => {
    const page = await open("applied", { holdTree: isDelete(name) });
    const renamed = (rows: unknown[]) => JSON.parse(JSON.stringify(rows).replace('"A"', '"A1"')) as unknown[];
    await menu(page, CHAPTER_ROW(CHAPTER), "[data-begin-rename-chapter]");
    await type(page, "A1");
    await page.gate.reached;
    await act(page);
    const atPress = { outline: page.outline(), commands: page.commands() };
    page.gate.release();
    await settles(name, page, renamed(outline));
    const sent = flow(page).filter((entry) => entry.length > 1);
    expect({ atPress, sentences: page.sentences(), revisions: sent.map((entry) => entry.split(" ").at(-1)) })
      .toEqual({ atPress: { outline: renamed(outline), commands: 0 }, sentences: [], revisions: ["3", "4"] });
  });

  // Each act names the item of a create that waits. When that create fails, only it has a sentence, and a deleted item none.
  const NO_CHAPTER = { sentences: ["无法在此位置创建章，请检查目录。"], outline: [["Volume A", ["A", "B", "C", "✎New"]], ["Volume B", []]] };
  const NO_VOLUME = { sentences: ["无法创建卷，请检查标题。"], outline: [...BEFORE, ["✎New", []]] };
  const ON_NEW: { name: string; create: string; act: (page: Opened) => Promise<void>; outline: unknown[];
    refused: { sentences: string[]; outline: unknown[] } }[] = [
    { name: "a rename of the new Chapter", create: "Chapter", act: async (page) => {
      await menu(page, NEW_ROW, "[data-begin-rename-chapter]"); await type(page, "Name");
    }, outline: [["Volume A", ["A", "B", "C", "Name"]], ["Volume B", []]], refused: NO_CHAPTER },
    { name: "a move up of the new Chapter", create: "Chapter", act: (page) => menu(page, NEW_ROW, '[data-chapter-move="up"]'),
      outline: [["Volume A", ["A", "B", "New", "C"]], ["Volume B", []]], refused: NO_CHAPTER },
    { name: "a move down of the Chapter above it", create: "Chapter", act: (page) => menu(page, CHAPTER_ROW(CHAPTER_C), '[data-chapter-move="down"]'),
      outline: [["Volume A", ["A", "B", "New", "C"]], ["Volume B", []]], refused: NO_CHAPTER },
    { name: "a delete of the new Chapter", create: "Chapter", act: async (page) => {
      await menu(page, NEW_ROW, "[data-delete-chapter]"); click(page.root, `${NEW_ROW} [data-confirm-delete-chapter]`);
    }, outline: BEFORE, refused: { sentences: [], outline: BEFORE } },
    { name: "a create below the new Chapter", create: "Chapter", act: async (page) => {
      await menu(page, NEW_ROW, '[data-chapter-placement="after"]'); await type(page, "Next");
    }, outline: [["Volume A", ["A", "B", "C", "New", "Next"]], ["Volume B", []]], refused: { ...NO_CHAPTER,
      outline: [["Volume A", ["A", "B", "C", "✎New", "✎Next"]], ["Volume B", []]] } },
    { name: "a move of the new Chapter to another Volume", create: "Chapter", act: (page) => moveToVolume(page, NEW_ROW),
      outline: [["Volume A", ["A", "B", "C"]], ["Volume B", ["New"]]], refused: NO_CHAPTER },
    { name: "a move of a Chapter to the new Volume", create: "Volume",
      act: (page) => moveToVolume(page, CHAPTER_ROW(CHAPTER_B), "[data-menu-card] [data-menu-row]:last-child"),
      outline: [["Volume A", ["A", "C"]], ["Volume B", []], ["New", ["B"]]], refused: NO_VOLUME },
    { name: "a delete of the new Volume", create: "Volume", act: async (page) => {
      await menu(page, NEW_VOLUME_ROW, "[data-delete-volume]"); click(page.root, `${NEW_VOLUME_ROW} [data-confirm-delete-volume]`);
    }, outline: BEFORE, refused: { sentences: [], outline: BEFORE } },
    { name: "a create in the new Volume", create: "Volume", act: async (page) => {
      await menu(page, NEW_VOLUME_ROW, '[data-chapter-placement="append"]'); await type(page, "Next");
    }, outline: [["Volume A", ["A", "B", "C"]], ["Volume B", []], ["New", ["Next"]]], refused: NO_VOLUME },
  ];
  it.each(ON_NEW)("shows $name at the press before the answer of the create, and sends it after that answer", async ({ name, create, act, outline }) => {
    const page = await open("applied", { holdTree: isDelete(name) });
    await action(`a create of a ${create}`).act(page);
    await page.gate.reached;
    await act(page);
    const atPress = { outline: page.outline(), commands: page.commands() };
    page.gate.release();
    await settles(name, page, outline);
    expect({ atPress, sentences: page.sentences() }).toEqual({ atPress: { outline, commands: 0 }, sentences: [] });
  });
  it.each(ON_NEW.filter(({ name }) => name.startsWith("a delete")))("opens nothing after $name and the answer of its create", async ({ create, act }) => {
    const page = await open();
    await action(`a create of a ${create}`).act(page);
    await page.gate.reached;
    await act(page);
    page.gate.release();
    await expect.poll(() => page.commands()).toBe(2);
    await expect.poll(() => page.tree().getAttribute("aria-busy")).toBeNull();
    for (let frame = 0; frame < 20; frame += 1) await new Promise((resolve) => { requestAnimationFrame(resolve); });
    // The open Chapter A can read itself again.
    expect({ opens: page.sent.filter((entry) => entry.startsWith("PUT ") || (/^GET [^ ]*\/chapters\//.test(entry) && !entry.includes(CHAPTER))),
      alerts: [...page.root.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent) }).toEqual({ opens: [], alerts: [] });
  });
  it.each(ON_NEW)("sends nothing for $name after a refused create, and shows only the sentence of the create", async ({ create, act, refused }) => {
    const page = await open("applied", { ends: ["refused"] });
    await action(`a create of a ${create}`).act(page);
    await page.gate.reached;
    await act(page);
    page.gate.release();
    await expect.poll(() => page.tree().getAttribute("aria-busy")).toBeNull();
    expect({ sentences: page.sentences(), outline: page.outline(), commands: page.commands() })
      .toEqual({ ...refused, commands: 1 });
  });

  it("creates a Chapter at the end of its Volume at an Enter after the Chapter above it was refused", async () => {
    const page = await open("applied", { ends: ["refused"] });
    await action("a create of a Chapter").act(page);
    await page.gate.reached;
    await menu(page, NEW_ROW, '[data-chapter-placement="before"]');
    await type(page, "Next");
    page.gate.release();
    await expect.poll(() => page.sentences()).toEqual(["无法在此位置创建章，请检查目录。"]);
    const form = [...page.tree().querySelectorAll<HTMLInputElement>("form[data-create-chapter] input")].find((input) => input.value === "Next")!;
    form.form!.requestSubmit();
    await expect.poll(() => page.outline()).toEqual([["Volume A", ["A", "B", "C2", "Next", "✎New"]], ["Volume B", []]]);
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
    const atPress = { outline: page.outline(), sentences: page.sentences() };
    // The rename waits only for the answer of the command, and not for the tree read after it.
    await expect.poll(() => page.commands()).toBe(holds === "read" ? 2 : 0);
    page.gate.release();
    page.treeGate.release();
    await expect.poll(() => page.readsAfter()).toBe(2);
    await expect.poll(() => page.outline()).toEqual([["Volume A", ["A", "C2", "R"]], ["Volume B", []]]);
    expect({ atPress, requests: flow(page) }).toEqual({
      atPress: { outline: [["Volume A", ["A", "C", "R"]], ["Volume B", []]], sentences: [] },
      requests: [PATCH(CHAPTER_C, "3"), "T", PATCH(CHAPTER_B, "4"), "T"] });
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
/** One tree command, on the tree revision `3`. */
const sentCommand = (method: string, path: string, schema: string, input: Record<string, unknown>) => [
  `${method} ${API}/${path} ${JSON.stringify({ command_schema: `storyos.command.${schema}.request.v1`,
    [`${schema.replace("-", "_")}_input`]: { ...input, expected_tree_revision: "3", ...ENVELOPE } })}`,
];
const update = (item: "chapter" | "volume", id: string, title: string, order: string, volume_id?: string) =>
  [...sentCommand("PATCH", `${item}s/${id}`, `update-${item}`, { title, order, ...volume_id === undefined ? {} : { volume_id } }), TREE_READ];
const created = (input: Record<string, unknown>) => [...sentCommand("POST", `volumes/${VOLUME}/chapters`, "create-chapter", input), TREE_READ];
const NEW_IDS = ["chapter_id", "first_block_id"];
const REQUESTS: Record<string, string[]> = {
  "a rename of a Chapter": update("chapter", CHAPTER_B, "New", "2"),
  "a rename of a Volume": update("volume", VOLUME_B, "New", "2"),
  "a move up of a Chapter": update("chapter", CHAPTER_C, "C", "2"),
  "a move down of a Chapter": update("chapter", CHAPTER, "A", "2"),
  "a move of a Chapter to another Volume": update("chapter", CHAPTER_B, "B", "1", VOLUME_B),
  "a move up of a Volume": update("volume", VOLUME_B, "Volume B", "1"),
  "a move down of a Volume": update("volume", VOLUME, "Volume A", "2"),
  "a create of a Chapter": created({ title: "New", identity: NEW_IDS }),
  "a create before a Chapter": created({ title: "New", identity: NEW_IDS, placement: { kind: "before", chapter_id: CHAPTER_B } }),
  "a create after a Chapter": created({ title: "New", identity: NEW_IDS, placement: { kind: "after", chapter_id: CHAPTER_B } }),
  "a create of a Volume": [...sentCommand("POST", "volumes", "create-volume", { title: "New", volume_id: "new" }), TREE_READ],
  "a delete of a Chapter": [...sentCommand("DELETE", `chapters/${CHAPTER_B}`,
    "delete-chapter", {})],
  "a delete of a Volume": [...sentCommand("DELETE", `volumes/${VOLUME_B}`,
    "delete-volume", {})],
};
