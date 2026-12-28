import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { CHAPTER_B, CHAPTER_C, openWorkspace, P, RETURN_C, seedRun, SWITCH, UNDO, useArrivalWorkspace, VOLUME } from "./chapter-arrival-harness.ts";
import { CHAPTER } from "./scenario.ts";

// Two commands of the tree, where the end of the first one changes the editor or the view (ADR 0164, #2676). The fake
// refuses a command on an earlier tree revision, as the Server does.
useArrivalWorkspace();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
const CREATE = `POST ${P}/volumes/${VOLUME}/chapters`;
const RENAME_VOLUME = `PATCH ${P}/volumes/${VOLUME}`;
const deletes = (id: string) => `DELETE ${P}/chapters/${id}`;
const element = <Item extends HTMLElement>(selector: string) => document.querySelector<Item>(selector);
const click = async (selector: string) => {
  await expect.poll(() => element(selector)).not.toBeNull();
  await userEvent.click(element(selector)!);
};
const frames = async (count: number) => {
  for (let frame = 0; frame < count; frame += 1) await new Promise((resolve) => { requestAnimationFrame(resolve); });
};
const text = (selector: string) => [...document.querySelectorAll(selector)].map((item) => item.textContent?.trim());
const page = () => ({ volumes: text("[data-volume-title]"), chapters: text("[data-chapter-title]"),
  sentences: text('[role="alert"]') });
const rests = () => expect.poll(() => element("[aria-busy]"), { timeout: 5_000 }).toBeNull();
/** The commands of the tree in the order of the requests. */
const commands = ({ server }: Workspace) => server.requests.filter((name) => /^(POST|PATCH|DELETE) [^ ]*\/(chapters|volumes)(\/|$)/.test(name));
const open = (prepare: (server: Workspace["server"]) => void = () => {}) => openWorkspace((server) => {
  Object.assign(server, { deleteChapter: true, undoEdits: true, acceptEdits: true, sessionBases: true });
  prepare(server);
});
const removes = async (id: string) => {
  await click(`[data-chapter-menu="${id}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
};
const renamesVolume = async () => {
  await click(`[data-create-chapter-menu="${VOLUME}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard("New{Enter}");
};
const newChapter = async () => {
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await expect.poll(() => element("form[data-create-chapter] input")).not.toBeNull();
};

it("creates two Chapters one after the other, and the first one does not take the focus from the form of the second", async () => {
  const workspace = await open();
  workspace.server.hold(CREATE);
  await newChapter();
  await userEvent.keyboard("First{Enter}");
  await expect.poll(() => workspace.server.isHeld(CREATE)).toBe(true);
  await newChapter();
  await userEvent.keyboard("Sec");
  const atPress = page().chapters;
  workspace.server.release(CREATE);
  await expect.poll(() => workspace.shown()).toMatchObject({ title: "First", editable: true });
  await rests();
  expect([document.activeElement === element("form[data-create-chapter] input"), commands(workspace)]).toEqual([true, [CREATE]]);
  await userEvent.keyboard("ond{Enter}");
  await expect.poll(() => workspace.shown()).toMatchObject({ title: "Second", editable: true });
  await rests();
  expect({ atPress, ...page(), commands: commands(workspace) }).toEqual({ atPress: ["Chapter A", "Chapter B", "Chapter C", "First"],
    volumes: ["Volume A"], chapters: ["Chapter A", "Chapter B", "Chapter C", "First", "Second"], sentences: [],
    commands: [CREATE, CREATE] });
});

it("opens the second of two new Chapters when its Enter comes before the first answer", async () => {
  const workspace = await open();
  workspace.server.hold(CREATE);
  for (const title of ["First", "Second"]) {
    await newChapter();
    await userEvent.keyboard(`${title}{Enter}`);
  }
  expect(page().chapters).toEqual(["Chapter A", "Chapter B", "Chapter C", "First", "Second"]);
  workspace.server.hold(SWITCH);
  await expect.poll(() => workspace.server.isHeld(CREATE)).toBe(true);
  workspace.server.release(CREATE);
  // The second create lands while the page opens the first Chapter.
  await expect.poll(() => commands(workspace)).toEqual([CREATE, CREATE]);
  await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
  await rests();
  workspace.server.release(SWITCH);
  await expect.poll(() => workspace.shown(), { timeout: 5_000 }).toMatchObject({ title: "Second", editable: true });
  await userEvent.keyboard("x");
  await expect.poll(() => [workspace.shown().title, workspace.shown().body]).toEqual(["Second", "x"]);
});

it("reads nothing at a click on the row of a new Chapter before its answer, and opens it at the answer with the caret", async () => {
  const workspace = await open();
  workspace.server.hold(CREATE);
  await newChapter();
  await userEvent.keyboard("First{Enter}");
  await expect.poll(() => workspace.server.isHeld(CREATE)).toBe(true);
  // The click on another Chapter is a later choice than the Enter, and the click on the new row is a later one again.
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.ready(), { timeout: 5_000 }).toMatchObject({ title: "Chapter B", editable: true });
  const row = element("li[data-chapter-id]:last-child [data-chapter-title]")!;
  const id = row.getAttribute("data-chapter-id")!;
  await userEvent.click(row);
  const atClick = workspace.server.requests.filter((name) => name.includes(id));
  workspace.server.release(CREATE);
  await expect.poll(() => workspace.ready(), { timeout: 5_000 }).toMatchObject({ title: "First", editable: true });
  await userEvent.keyboard("x");
  await expect.poll(() => workspace.shown().body).toBe("x");
  expect({ atClick, created: workspace.server.created }).toEqual({ atClick: [], created: [id] });
});

it("does not open a new Chapter that the author deleted before its answer", async () => {
  const workspace = await open();
  workspace.server.hold(CREATE);
  await newChapter();
  await userEvent.keyboard("First{Enter}");
  await expect.poll(() => workspace.server.isHeld(CREATE)).toBe(true);
  const id = element("li[data-chapter-id]:last-child")!.getAttribute("data-chapter-id")!;
  await removes(id);
  workspace.server.hold(deletes(id));
  workspace.server.release(CREATE);
  await expect.poll(() => workspace.server.isHeld(deletes(id))).toBe(true);
  await frames(20);
  workspace.server.release(deletes(id));
  await rests();
  await frames(20);
  expect({ requests: workspace.server.requests.filter((name) => name.includes(id)), switches: workspace.server.switches, title: workspace.shown().title, page: page() })
    .toEqual({ requests: [deletes(id)], switches: [], title: "Chapter A", page: { volumes: ["Volume A"], chapters: ["Chapter A", "Chapter B", "Chapter C"], sentences: [] } });
});

it.each(["before", "after"])("goes to the Chapter of a click during the open of a new Chapter: %s the next new Chapter lands", async (order) => {
  const workspace = await open();
  workspace.server.hold(SWITCH);
  await newChapter();
  await userEvent.keyboard("First{Enter}");
  await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
  workspace.server.hold(CREATE);
  await newChapter();
  await userEvent.keyboard("Second{Enter}");
  await expect.poll(() => workspace.server.isHeld(CREATE)).toBe(true);
  if (order === "before") await userEvent.click(workspace.button(CHAPTER_B));
  workspace.server.release(CREATE);
  await rests();
  if (order === "after") await userEvent.click(workspace.button(CHAPTER_B));
  workspace.server.release(SWITCH);
  await expect.poll(() => workspace.shown(), { timeout: 5_000 }).toMatchObject({ title: "Chapter B", editable: true });
  await frames(20);
  expect([workspace.shown().title, page()]).toEqual(["Chapter B", { volumes: ["Volume A"],
    chapters: ["Chapter A", "Chapter B", "Chapter C", "First", "Second"], sentences: [] }]);
});

it.each([
  { choice: "a row of the tree", to: "Chapter B", click: (workspace: Workspace) => userEvent.click(workspace.button(CHAPTER_B)) },
  { choice: "a candidate in the assistant panel", to: "Chapter C", click: () => click("[data-proposal-return]") },
])("stays in the Chapter of $choice that the author chose after the Enter of a new Chapter", async ({ to, click: choose }) => {
  const workspace = await open((server) => { seedRun(server, CHAPTER_C, [RETURN_C]); });
  workspace.server.hold(CREATE);
  await newChapter();
  await userEvent.keyboard("First{Enter}");
  await expect.poll(() => workspace.server.isHeld(CREATE)).toBe(true);
  await choose(workspace);
  await expect.poll(() => workspace.ready(), { timeout: 5_000 }).toMatchObject({ title: to, editable: true });
  workspace.server.release(CREATE);
  await rests();
  await frames(20);
  expect([workspace.shown().title, page().chapters.at(-1)]).toEqual([to, "First"]);
});

it("takes no letter during the Undo of the second of two deletes, because the Server opens its Chapter", async () => {
  const workspace = await open();
  workspace.server.hold(deletes(CHAPTER));
  await removes(CHAPTER);
  await expect.poll(() => workspace.server.isHeld(deletes(CHAPTER))).toBe(true);
  await removes(CHAPTER_B);
  workspace.server.release(deletes(CHAPTER));
  await expect.poll(() => workspace.shown(), { timeout: 5_000 }).toMatchObject({ title: "Chapter C", editable: true });
  await rests();
  workspace.server.hold(UNDO);
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  expect(workspace.shown()).toMatchObject({ title: "Chapter C", editable: false });
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.shown(), { timeout: 5_000 }).toMatchObject({ title: "Chapter B", body: "Beta", editable: true });
  expect(page().chapters).toEqual(["Chapter B", "Chapter C"]);
});

it("sends a delete that waited after the composition that is open at its turn", async () => {
  const workspace = await open();
  workspace.server.hold(RENAME_VOLUME);
  await renamesVolume();
  await expect.poll(() => workspace.server.isHeld(RENAME_VOLUME)).toBe(true);
  await removes(CHAPTER_C);
  await workspace.typeAtEnd("!");
  const editor = workspace.editor();
  editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  workspace.server.release(RENAME_VOLUME);
  await frames(20);
  const during = [page(), commands(workspace)];
  editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
  await expect.poll(() => commands(workspace), { timeout: 5_000 }).toEqual([RENAME_VOLUME, deletes(CHAPTER_C)]);
  await rests();
  const rest = { volumes: ["Volume ANew"], chapters: ["Chapter A", "Chapter B"], sentences: [] };
  expect([during, page(), workspace.shown().body]).toEqual([[rest, [RENAME_VOLUME]], rest, "Base!"]);
});

// The delete of another Chapter does not change the text or its base (#2676).
it.each(["letters", "a composition"])("keeps the editor through the answer of a delete of another Chapter: %s", async (kind) => {
  const workspace = await open();
  workspace.server.hold(deletes(CHAPTER_C));
  await removes(CHAPTER_C);
  await expect.poll(() => workspace.server.isHeld(deletes(CHAPTER_C))).toBe(true);
  await workspace.typeAtEnd("!");
  const editor = workspace.editor();
  if (kind === "a composition") editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  workspace.server.release(deletes(CHAPTER_C));
  await rests();
  expect([workspace.editor() === editor, editor.contains(document.activeElement)]).toEqual([true, true]);
  if (kind === "a composition") editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
  await userEvent.keyboard("?");
  await expect.poll(() => workspace.server.texts[CHAPTER]!.body, { timeout: 5_000 }).toBe("Base!?");
  expect([workspace.editor() === editor, workspace.shown().body, page()]).toEqual([true, "Base!?",
    { volumes: ["Volume A"], chapters: ["Chapter A", "Chapter B"], sentences: [] }]);
});

// The jump moved the base of the Editor Session at the Server, so this editor takes no input before an open.
it.each(["the open after its command failed", "its command got no answer"])(
  "opens the Project after a delete of another Chapter when a jump to a candidate stopped: %s", async (stop) => {
    const workspace = await open((server) => { seedRun(server, CHAPTER_C, [RETURN_C]); });
    await expect.poll(() => element("[data-proposal-return]")?.tagName).toBe("BUTTON");
    if (stop === "its command got no answer") workspace.server.lostSwitch = 2;
    else workspace.server.holdAnswer(SWITCH);
    await click("[data-proposal-return]");
    if (stop !== "its command got no answer") {
      await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
      workspace.server.refuse.add(`GET ${P}`);
      workspace.server.release(SWITCH);
    }
    const shown = () => { const { title, editable, alert } = workspace.shown(); return [title, editable, alert === undefined]; };
    await expect.poll(shown).toEqual(["Chapter A", false, false]);
    workspace.server.refuse.delete(`GET ${P}`);
    await removes(CHAPTER_B);
    await expect.poll(() => workspace.shown(), { timeout: 5_000 }).toMatchObject({ title: "Chapter C", editable: true });
    expect(page().chapters).toEqual(["Chapter A", "Chapter C"]);
  });

it("opens the Chapter of a click during a delete of another Chapter after its answer", async () => {
  const workspace = await open();
  workspace.server.hold(deletes(CHAPTER_C));
  await removes(CHAPTER_C);
  await expect.poll(() => workspace.server.isHeld(deletes(CHAPTER_C))).toBe(true);
  workspace.button(CHAPTER_B).click();
  await frames(5);
  expect(workspace.server.requests).not.toContain(SWITCH);
  workspace.server.release(deletes(CHAPTER_C));
  await expect.poll(() => workspace.shown(), { timeout: 5_000 }).toMatchObject({ title: "Chapter B", body: "Beta", editable: true });
});

it.each([
  { name: "the open Chapter and then another one", first: CHAPTER, second: CHAPTER_C, shown: "Chapter B" },
  { name: "another Chapter and then the open one", first: CHAPTER_C, second: CHAPTER, shown: "Chapter B" },
  { name: "the open Chapter and then the one that opens after it", first: CHAPTER, second: CHAPTER_B, shown: "Chapter C" },
])("deletes $name", async ({ first, second, shown }) => {
  const workspace = await open();
  workspace.server.hold(deletes(first));
  await removes(first);
  await expect.poll(() => workspace.server.isHeld(deletes(first))).toBe(true);
  await removes(second);
  expect(page()).toEqual({ volumes: ["Volume A"], chapters: [shown], sentences: [] });
  workspace.server.release(deletes(first));
  await expect.poll(() => commands(workspace), { timeout: 5_000 }).toEqual([deletes(first), deletes(second)]);
  await expect.poll(() => workspace.shown(), { timeout: 5_000 }).toMatchObject({ title: shown, editable: true });
  await rests();
  expect(page()).toEqual({ volumes: ["Volume A"], chapters: [shown], sentences: [] });
});

it("gives a Chapter back with one sentence when the save before its delete finds a later text of another tab", async () => {
  const workspace = await open();
  workspace.server.editElsewhere(CHAPTER);
  workspace.stopIdle();
  await workspace.typeAtEnd("!");
  await removes(CHAPTER_C);
  await expect.poll(() => [workspace.shown().editable, page(), commands(workspace)], { timeout: 5_000 }).toEqual([true, {
    volumes: ["Volume A"], chapters: ["Chapter A", "Chapter B", "Chapter C"], sentences: ["无法删除章节。"] }, []]);
  await rests();
  // The page has the later Revision now, so the next delete goes.
  await removes(CHAPTER_C);
  await expect.poll(() => [commands(workspace), page().chapters], { timeout: 5_000 }).toEqual([[deletes(CHAPTER_C)], ["Chapter A", "Chapter B"]]);
});

it("sends a command of the workspace in the view with no Chapter, after the delete of the last Chapter", async () => {
  const workspace = await open();
  for (const id of [CHAPTER_C, CHAPTER_B]) {
    await removes(id);
    await rests();
  }
  workspace.server.hold(deletes(CHAPTER));
  await removes(CHAPTER);
  await expect.poll(() => workspace.server.isHeld(deletes(CHAPTER))).toBe(true);
  await renamesVolume();
  const atPress = page();
  workspace.server.release(deletes(CHAPTER));
  await expect.poll(() => element(".no-chapter-line"), { timeout: 5_000 }).not.toBeNull();
  await expect.poll(() => commands(workspace), { timeout: 5_000 }).toEqual([CHAPTER_C, CHAPTER_B, CHAPTER].map(deletes).concat(RENAME_VOLUME));
  await rests();
  expect([atPress, page()]).toEqual([{ volumes: ["Volume ANew"], chapters: [], sentences: [] },
    { volumes: ["Volume ANew"], chapters: [], sentences: [] }]);
});
