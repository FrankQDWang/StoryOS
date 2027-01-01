import { beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { CHAPTER_B, CHAPTER_C, P, SESSION_READ, UNDO, VOLUME, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { MAC } from "../../src/manuscript-tiptap-adapter.ts";
import { CHAPTER } from "./scenario.ts";
import { losesFirst } from "./undo-decision-page.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// Issue 2589 (ADR 0155): ⌘Z and the ⋯ in a Project with no Chapter take the commands of the tree back.
useArrivalWorkspace();
beforeAll(async () => {
  for (const href of ["/src/writing-workspace.css", "/src/new-project.css"]) {
    const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href });
    const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
    document.head.append(styles);
    await loaded;
  }
});

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
const VOLUMES = `POST ${P}/volumes`;
const UNCHANGED = "这次没有撤销，请稍后再试。";
const element = <Item extends HTMLElement>(selector: string) => document.querySelector<Item>(selector);
const click = async (selector: string) => {
  await expect.poll(() => element(selector)).not.toBeNull();
  await userEvent.click(element(selector)!);
};
const key = (keys = "{Meta>}z{/Meta}") => userEvent.keyboard(keys);
const undos = ({ server }: Workspace) => server.requests.filter((name) => name === UNDO).length;
const text = (selector: string) => [...document.querySelectorAll(selector)].map((item) => withoutNumber(item.textContent.trim()));
/** The names of the Volumes and the Chapters, whether the line of no Chapter shows, and the sentence. */
const page = () => ({ volumes: text("[data-volume-title]"), chapters: text("[data-chapter-title]"),
  empty: element(".no-chapter-line") !== null, sentence: element('.tree-panel [role="alert"]')?.textContent });
const EMPTY = { volumes: ["Volume A"], chapters: [], empty: true, sentence: undefined };
const shows = (expected: object) => expect.poll(page).toEqual({ ...EMPTY, ...expected });
const rests = () => expect.poll(() => element("[aria-busy]")).toBeNull();
const menu = async (undo: boolean, redo = false) => {
  await click("[data-manuscript-more]");
  const rows = () => [...document.querySelectorAll<HTMLButtonElement>("[data-manuscript-menu] [data-menu-row]")]
    .map((row) => [row.textContent, !row.disabled]);
  await expect.poll(rows).toEqual([[MAC ? "撤销⌘Z" : "撤销Ctrl+Z", undo], [MAC ? "重做⇧⌘Z" : "重做Ctrl+Shift+Z", redo]]);
};

/** A Project with the one Chapter C, and `prepare` on its Server. */
const open = (prepare: (server: Workspace["server"]) => void = () => {}) => openWorkspace((server) => {
  Reflect.deleteProperty(server.texts, CHAPTER);
  Reflect.deleteProperty(server.texts, CHAPTER_B);
  server.moveTo(CHAPTER_C);
  Object.assign(server, { deleteChapter: true, undoEdits: true, acceptEdits: true });
  prepare(server);
});
const deleteOnly = async (volumes = EMPTY.volumes) => {
  await click(`[data-chapter-menu="${CHAPTER_C}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
  await shows({ volumes });
  await rests();
};
/** The Project after the delete of its one Chapter. */
const emptied = async (prepare?: (server: Workspace["server"]) => void) => {
  const workspace = await open(prepare);
  await deleteOnly();
  return workspace;
};
const createVolume = async (title: string) => {
  await click("[data-add-chapter]");
  await click("[data-create-volume-action]");
  await userEvent.keyboard(`${title}{Enter}`);
};

it.each(["the key", "the ⋯"])("gives the deleted only Chapter back with its text: %s", async (way) => {
  const workspace = await emptied();
  const before = workspace.server.requests.length;
  if (way === "the ⋯") {
    await menu(true);
    await click('[data-menu-row="undo"]');
  } else await key();
  await expect.poll(() => element("[data-manuscript-editor]")).not.toBeNull();
  await expect.poll(workspace.shown).toMatchObject({ title: "Chapter C", body: "Gamma", editable: true });
  expect(page()).toEqual({ ...EMPTY, chapters: ["Chapter C"], empty: false });
  await rests();
  expect(workspace.server.requests.slice(before).filter((name) => name === UNDO)).toEqual([UNDO]);
  // The request has no Editor Session and no expected Head.
  expect(workspace.server.undoInputs.map((input) => Object.keys(input).sort())).toEqual([["client_contract_revision",
    "correlation_id", "expected_author_undo_frontier_sequence", "security_policy_revision"]]);
});

it.each(["the answer", "the end of the page"])("sends an Undo again after no answer, but not after the end of the page: %s", async (way) => {
  const workspace = await emptied();
  workspace.server.lostUndo = 1;
  workspace.server.hold(UNDO);
  await key();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  if (way === "the end of the page") await workspace.reload();
  workspace.server.release(UNDO);
  if (way === "the end of the page") await shows({});
  else await expect.poll(() => element("[data-manuscript-editor]")).not.toBeNull();
  await rests();
  expect([undos(workspace), new Set(workspace.server.undoKeys).size]).toEqual([way === "the end of the page" ? 1 : 2, 1]);
});

it("deletes the only Chapter after the result of a lost Undo", async () => {
  const workspace = await open();
  await createVolume("Later");
  await shows({ volumes: ["Volume A", "Later"], chapters: ["Chapter C"], empty: false });
  await rests();
  const goesOn = await losesFirst(workspace, false, key);
  await click(`[data-chapter-menu="${CHAPTER_C}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
  // Time for a request that must not go out yet.
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  const removal = `DELETE ${P}/chapters/${CHAPTER_C}`;
  const order = () => workspace.server.requests.filter((name) => name === UNDO || name === removal);
  expect(order()).toEqual([UNDO]);
  await goesOn();
  await shows({});
  await rests();
  expect([order(), new Set(workspace.server.undoKeys).size]).toEqual([[UNDO, UNDO, removal], 1]);
  // The next press takes the delete back.
  await key();
  await expect.poll(() => element("[data-manuscript-editor]")).not.toBeNull();
});

// The second press has no editor, and it finds its act only in the one that opens.
it("takes the delete and the letter back at two fast presses, and gives the letter again at ⇧⌘Z", async () => {
  const workspace = await open();
  await workspace.typeAtEnd("a");
  await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual(["Gammaa", "saved"]);
  await deleteOnly();
  workspace.server.hold(UNDO);
  await key();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await key();
  workspace.server.release(UNDO);
  const seen = () => [workspace.shown().body, workspace.saveState(), workspace.shown().editable, workspace.shown().alert,
    workspace.server.texts[CHAPTER_C]?.body, undos(workspace)];
  await expect.poll(seen).toEqual(["Gamma", "saved", true, undefined, "Gamma", 1]);
  await key("{Meta>}{Shift>}z{/Shift}{/Meta}");
  await expect.poll(seen).toEqual(["Gammaa", "saved", true, undefined, "Gammaa", 1]);
});

it("goes on in the editor with the step before the delete", async () => {
  const workspace = await open();
  await workspace.typeAtEnd("a");
  await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual(["Gammaa", "saved"]);
  await deleteOnly();
  await key();
  await expect.poll(() => element("[data-manuscript-editor]")).not.toBeNull();
  await expect.poll(workspace.shown).toMatchObject({ body: "Gammaa", editable: true });
  await expect.poll(workspace.saveState).toBe("saved");
  await key();
  await expect.poll(() => workspace.shown().body).toBe("Gamma");
});

it("takes a new Volume and then the delete back, one press for each", async () => {
  const workspace = await emptied();
  await createVolume("Later");
  await shows({ volumes: ["Volume A", "Later"] });
  await rests();
  await key();
  await shows({});
  await rests();
  await key();
  await expect.poll(() => page().chapters).toEqual(["Chapter C"]);
  expect(undos(workspace)).toBe(2);
});

it("counts each press during the wait for the answer, and a held key does nothing", async () => {
  const workspace = await emptied();
  await createVolume("One");
  await rests();
  await createVolume("Two");
  await shows({ volumes: ["Volume A", "One", "Two"] });
  await rests();
  workspace.server.hold(UNDO);
  await key();
  await key();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await menu(true, true);
  await userEvent.keyboard("{Escape}");
  expect([undos(workspace), page().volumes]).toEqual([1, ["Volume A"]]);
  workspace.server.release(UNDO);
  await shows({});
  await rests();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, repeat: true, bubbles: true, cancelable: true }));
  await new Promise(requestAnimationFrame);
  expect(undos(workspace)).toBe(2);
});

it("ends a press with no sentence of its own when the Server refuses the command that it waits for", async () => {
  const workspace = await emptied();
  workspace.server.hold(VOLUMES);
  await createVolume("Later");
  await expect.poll(() => workspace.server.isHeld(VOLUMES)).toBe(true);
  await key();
  await menu(true, true);
  await userEvent.keyboard("{Escape}");
  // Another tab changes the tree, so the Server refuses the new Volume.
  workspace.server.treeElsewhere();
  workspace.server.release(VOLUMES);
  await expect.poll(() => element("[data-create-volume-error]")).not.toBeNull();
  await rests();
  expect([undos(workspace), page()]).toEqual([0, EMPTY]);
});

it("takes a new Volume back that is on its way at the press, and then the command before it", async () => {
  const workspace = await emptied();
  await createVolume("One");
  await shows({ volumes: ["Volume A", "One"] });
  await rests();
  workspace.server.holdAnswer(VOLUMES);
  await createVolume("Two");
  await expect.poll(() => workspace.server.isHeld(VOLUMES)).toBe(true);
  await key();
  await expect.poll(() => page().volumes).toEqual(["Volume A", "One"]);
  await key();
  await expect.poll(() => page().volumes).toEqual(["Volume A"]);
  expect(undos(workspace)).toBe(0);
  workspace.server.release(VOLUMES);
  await shows({});
  await rests();
  expect(undos(workspace)).toBe(2);
});

const NEW_VOLUME = '[name="volume-title"]';
const volumeRequests = ({ server }: Workspace) => server.requests.filter((name) => name === VOLUMES).length;
const menuVolume = async () => {
  await click("[data-add-chapter]");
  await click("[data-create-volume-action]");
  await new Promise(requestAnimationFrame);
};

it("opens no form of a new Volume during an Undo, so a waiting press takes no new Volume back", async () => {
  const workspace = await emptied();
  await createVolume("One");
  await rests();
  await createVolume("Two");
  await shows({ volumes: ["Volume A", "One", "Two"] });
  await rests();
  workspace.server.hold(UNDO);
  await key();
  await key();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await menuVolume();
  expect(element(NEW_VOLUME)).toBeNull();
  workspace.server.release(UNDO);
  await shows({});
  await rests();
  expect([undos(workspace), volumeRequests(workspace)]).toEqual([2, 2]);
  // After the Undo, the form opens again.
  await createVolume("New");
  await shows({ volumes: ["Volume A", "New"] });
});

it("opens no form during the Undo that gives the Chapter back", async () => {
  const workspace = await emptied();
  workspace.server.hold(UNDO);
  await key();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await menuVolume();
  expect(element(NEW_VOLUME)).toBeNull();
  workspace.server.release(UNDO);
  await expect.poll(() => page().chapters).toEqual(["Chapter C"]);
});

it.each([
  ["Volume", VOLUMES, NEW_VOLUME, "[data-add-chapter]", "[data-create-volume-action]"],
  ["Chapter", `POST ${P}/volumes/${VOLUME}/chapters`, '[name="chapter-title"]',
    `[data-create-chapter-menu="${VOLUME}"]`, '[data-chapter-placement="append"]'],
] as const)("keeps the text of an open form of a new %s during an Undo, and sends it at the next Enter", async (_name, request, field, opener, row) => {
  const workspace = await emptied();
  await createVolume("Later");
  await rests();
  // The Server refuses the title, and the form comes back with it while the author is at another control.
  workspace.server.hold(request);
  await click(opener);
  await click(row);
  await userEvent.keyboard("Kept{Enter}");
  await expect.poll(() => workspace.server.isHeld(request)).toBe(true);
  element("[data-search-toggle]")!.focus();
  workspace.server.treeElsewhere();
  workspace.server.release(request);
  await expect.poll(() => element<HTMLInputElement>(field)?.value).toBe("Kept");
  await rests();
  workspace.server.hold(UNDO);
  await key();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await userEvent.click(element(field)!);
  await userEvent.keyboard("{End}!{Enter}");
  const sent = () => workspace.server.requests.filter((name) => name === request).length;
  const before = sent();
  expect(element<HTMLInputElement>(field)?.value).toBe("Kept!");
  workspace.server.release(UNDO);
  await expect.poll(() => page().volumes).toEqual(["Volume A"]);
  await rests();
  expect([sent(), element<HTMLInputElement>(field)?.value]).toEqual([before, "Kept!"]);
  await userEvent.click(element(field)!);
  await userEvent.keyboard("{Enter}");
  await expect.poll(sent).toBe(before + 1);
});

it("goes on with the second press when the Undo in the editor leaves the Project with no Chapter", async () => {
  const workspace = await emptied();
  await createVolume("Later");
  await rests();
  await click(`[data-create-chapter-menu="${VOLUME}"]`);
  await click('[data-chapter-placement="append"]');
  await userEvent.keyboard("First{Enter}");
  await expect.poll(() => [page().chapters, element("[data-manuscript-editor]") !== null]).toEqual([["First"], true]);
  await expect.poll(workspace.saveState).toBe("saved");
  await rests();
  await key();
  await key();
  await shows({});
  await rests();
  expect(undos(workspace)).toBe(2);
});

it("opens no second form of a new Chapter while the create and the delete of the first one wait", async () => {
  const workspace = await emptied();
  const create = `POST ${P}/volumes/${VOLUME}/chapters`;
  workspace.server.hold(create);
  const form = async () => { await click("[data-add-chapter]"); await click('[data-chapter-placement="append"]'); };
  await form();
  await userEvent.keyboard("First{Enter}");
  await expect.poll(() => workspace.server.isHeld(create)).toBe(true);
  await click("[data-chapter-menu]");
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
  await shows({});
  await form();
  const second = element("form[data-create-chapter]");
  workspace.server.release(create);
  await rests();
  await shows({});
  expect({ second, created: workspace.server.created.length }).toEqual({ second: null, created: 1 });
});

it("shows a hint at Enter with no title for a new Volume, and makes a new Chapter with no name", async () => {
  await emptied();
  const hints: unknown[] = [];
  for (const kind of ["chapter", "volume"]) {
    await click("[data-add-chapter]");
    await click(kind === "volume" ? "[data-create-volume-action]" : '[data-chapter-placement="append"]');
    const field = () => document.querySelector<HTMLInputElement>(`form[data-create-${kind}] input`);
    await expect.poll(() => document.activeElement === field() && field() !== null).toBe(true);
    let hint = false;
    field()!.addEventListener("invalid", () => { hint = true; });
    await userEvent.keyboard("{Enter}");
    hints.push([hint, field()?.validity.valueMissing, document.activeElement === field()]);
    await userEvent.keyboard("{Escape}");
    await expect.poll(field).toBeNull();
  }
  expect(hints).toEqual([[false, undefined, false], [true, true, true]]);
});

it("takes a new first Chapter back in its editor, and then the command before it with no Chapter", async () => {
  const workspace = await emptied();
  await createVolume("Later");
  await rests();
  await click(`[data-create-chapter-menu="${VOLUME}"]`);
  await click('[data-chapter-placement="append"]');
  await userEvent.keyboard("First{Enter}");
  await expect.poll(() => [page().chapters, element("[data-manuscript-editor]") !== null]).toEqual([["First"], true]);
  await expect.poll(workspace.saveState).toBe("saved");
  await rests();
  element("[data-manuscript-more]")!.focus();
  await key();
  await shows({ volumes: ["Volume A", "Later"] });
  await rests();
  await key();
  await shows({});
  expect(workspace.server.undoInputs.map((input) => "editor_session_id" in input)).toEqual([true, false]);
});

it.each(["the read of the Project", "the read of the Editor Session"])(
  "keeps the letters in the first Chapter, and opens it later, when %s fails", async (step) => {
    const workspace = await emptied();
    const { server } = workspace;
    const create = `POST ${P}/volumes/${VOLUME}/chapters`;
    server.hold(create);
    await click(`[data-create-chapter-menu="${VOLUME}"]`);
    await click('[data-chapter-placement="append"]');
    await userEvent.keyboard("First{Enter}");
    await expect.poll(() => workspace.shown().editable).toBe(true);
    await userEvent.keyboard("new");
    server.refuse.add(step === "the read of the Project" ? `GET ${P}` : SESSION_READ);
    workspace.stopIdle();
    server.release(create);
    await expect.poll(workspace.idles).toBe(1);
    const during = workspace.shown().body;
    server.refuse.clear();
    workspace.stopIdle(false);
    workspace.runIdle();
    await expect.poll(() => ({ ...workspace.ready(), save: workspace.saveState() }), { timeout: 8_000 })
      .toEqual({ title: "First", body: "new", editable: true, alert: undefined, save: "saved" });
    expect(during).toBe("new");
  });

it("shows the first Chapter in each frame of the switch to its editor, also before the tree read of the workspace", async () => {
  const workspace = await emptied();
  const TREE = `GET ${P}/manuscript/tree`;
  await click(`[data-create-chapter-menu="${VOLUME}"]`);
  await click('[data-chapter-placement="append"]');
  workspace.server.hold(TREE);
  // Each list from the first one that has a Chapter.
  const lists = new Set<string>();
  const look = new MutationObserver(() => { if (lists.size > 0 || page().chapters.length > 0) lists.add(page().chapters.join()); });
  look.observe(document.body, { subtree: true, childList: true, characterData: true });
  await userEvent.keyboard("First{Enter}");
  await expect.poll(() => page().chapters).toEqual(["First"]);
  await expect.poll(() => element("[data-manuscript-editor]")).not.toBeNull();
  await expect.poll(() => workspace.server.isHeld(TREE)).toBe(true);
  const shown = page().chapters;
  look.disconnect();
  workspace.server.release(TREE);
  expect({ lists: [...lists], shown }).toEqual({ lists: ["First"], shown: ["First"] });
  await rests();
});

it.each(["an Undo", "the next command of the tree"])("ends the sentence of a refused delete at %s", async (way) => {
  const workspace = await emptied();
  await createVolume("Later");
  await rests();
  const [volume] = workspace.server.laterVolumes;
  // The answer of this delete does not come.
  workspace.server.routes.set(`DELETE ${P}/volumes/${volume!.id}`, () => { throw new TypeError("Failed to fetch"); });
  await click(`[data-create-chapter-menu="${volume!.id}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-volume]");
  await shows({ volumes: ["Volume A", "Later"], sentence: "无法删除卷。" });
  await rests();
  if (way === "an Undo") await key();
  else await createVolume("Next");
  await shows({ volumes: way === "an Undo" ? ["Volume A"] : ["Volume A", "Later", "Next"] });
  await rests();
  expect(page().sentence).toBeUndefined();
});

it("does no waiting press after an Undo with no answer, because the new frontier can be of another tab", async () => {
  const workspace = await emptied();
  await createVolume("One");
  await rests();
  workspace.server.lostUndo = 3;
  workspace.server.hold(UNDO);
  await key();
  await key();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  workspace.server.release(UNDO);
  await shows({ sentence: UNCHANGED });
  await rests();
  // The three requests are the one Undo and its repeats. The delete of the Chapter stays.
  expect([workspace.server.undoKeys.length, new Set(workspace.server.undoKeys).size]).toEqual([3, 1]);
});

it("gives no waiting press to the editor that shows after an Undo with no answer", async () => {
  const workspace = await open();
  await createVolume("One");
  await rests();
  await deleteOnly(["Volume A", "One"]);
  workspace.server.lostUndo = 3;
  workspace.server.hold(UNDO);
  await key();
  await key();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  workspace.server.release(UNDO);
  await expect.poll(() => [page().chapters, element("[data-manuscript-editor]") !== null]).toEqual([["Chapter C"], true]);
  await rests();
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  expect([page().volumes, new Set(workspace.server.undoKeys).size]).toEqual([["Volume A", "One"], 1]);
});

it("starts no delete of a Volume while the Undo runs, as during each other command of the tree", async () => {
  const workspace = await emptied();
  await createVolume("Later");
  await rests();
  workspace.server.hold(UNDO);
  await key();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await click(`[data-create-chapter-menu="${VOLUME}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-volume]");
  await new Promise(requestAnimationFrame);
  expect([page(), workspace.server.requests.filter((name) => name.startsWith("DELETE") && name.includes("/volumes/"))])
    .toEqual([EMPTY, []]);
  workspace.server.release(UNDO);
  await shows({});
});

it("has no row and no effect for a delete from before the load", async () => {
  const workspace = await emptied();
  await workspace.reload();
  await shows({});
  await menu(false);
  await userEvent.keyboard("{Escape}");
  await key();
  await new Promise(requestAnimationFrame);
  expect([undos(workspace), page()]).toEqual([0, EMPTY]);
});

it.each([
  ["the name field of the Project", async () => { await click("[data-project-menu]"); await click('[data-menu-row="rename"]'); }],
  ["an open menu", () => click("[data-add-chapter]")],
] as const)("starts no Undo from %s", async (_name, place) => {
  const workspace = await emptied();
  await place();
  await key();
  await new Promise(requestAnimationFrame);
  expect(undos(workspace)).toBe(0);
});

it("reads the Project again after a change of another tab, and takes nothing back at that press", async () => {
  const workspace = await emptied();
  const other = { id: "018f0000-0000-7001-8000-000000258901", title: "Other tab" };
  workspace.server.laterVolumes.push(other);
  workspace.server.act("tree", () => { workspace.server.laterVolumes.length = 0; });
  await key();
  await shows({ volumes: ["Volume A", "Other tab"], sentence: UNCHANGED });
  await rests();
  await key();
  await shows({ volumes: ["Volume A", "Other tab"] });
  await menu(false);
  expect(undos(workspace)).toBe(1);
});

it("opens the Chapter of another tab at the press, and takes nothing back", async () => {
  const workspace = await emptied();
  workspace.server.undoElsewhere();
  await key();
  await expect.poll(() => page().chapters).toEqual(["Chapter C"]);
  expect([undos(workspace), workspace.server.texts[CHAPTER_C]?.body]).toEqual([1, "Gamma"]);
});

it("keeps the sentence of an Undo until the next command of the tree", async () => {
  const workspace = await emptied();
  workspace.server.act("plain");
  await key();
  await shows({ sentence: UNCHANGED });
  // A rename to the same name is no command. The next command of the tree ends the sentence.
  await click(`[data-create-chapter-menu="${VOLUME}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard("{Enter}");
  await shows({ sentence: UNCHANGED });
  await rests();
  workspace.server.hold(VOLUMES);
  await createVolume("Later");
  await shows({ volumes: ["Volume A", "Later"] });
  await expect.poll(() => workspace.server.isHeld(VOLUMES)).toBe(true);
  workspace.server.release(VOLUMES);
  await rests();
});

it("repeats the same Undo when its answer does not come", async () => {
  const workspace = await emptied((server) => { server.lostUndo = 1; });
  await key();
  await expect.poll(() => page().chapters).toEqual(["Chapter C"]);
  await expect.poll(() => [workspace.server.undoKeys.length, new Set(workspace.server.undoKeys).size]).toEqual([2, 1]);
});

it("shows no sentence when the read has the Undo whose answers did not come", async () => {
  const workspace = await emptied();
  await createVolume("Later");
  await shows({ volumes: ["Volume A", "Later"] });
  await rests();
  workspace.server.lostUndo = 3;
  await key();
  await shows({});
  await rests();
  expect(page()).toEqual(EMPTY);
});

it.each([["the Undo", [UNDO]], ["the Undo and the reads", [UNDO, `GET ${P}`]]] as const)(
  "keeps the tree and tells it when the Server is away for %s, and the next press is the same Undo", async (_name, away) => {
  const workspace = await emptied();
  for (const name of away) workspace.server.refuse.add(name);
  await key();
  await shows({ sentence: UNCHANGED });
  await rests();
  workspace.server.refuse.clear();
  await key();
  await expect.poll(() => page().chapters).toEqual(["Chapter C"]);
  await expect.poll(() => [workspace.server.undoKeys.length, new Set(workspace.server.undoKeys).size]).toEqual([4, 1]);
});
