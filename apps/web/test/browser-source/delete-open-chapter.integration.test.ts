import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { jsonResponse, CHAPTER } from "./scenario.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, READ_B, SWITCH, UNDO, VOLUME, openProposals, openWorkspace, restoreOf } from "./chapter-arrival-harness.ts";
import { ONE, ROUTES, click, element, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { eachFrame, frameOfUndo, redo, start, undo } from "./undo-decision-page.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// At the confirm of the delete of the Chapter that shows, the page shows the next one, as at a click on it (ADR 0123, ADR 0168).
useDecisionPage();

type Server = Workspace["server"];
const DELETE = (chapter: string) => `DELETE ${P}/chapters/${chapter}`;
const VOLUMES = ["018f0000-0000-7001-8000-000000274301", "018f0000-0000-7001-8000-000000274302"];
const rows = () => [...document.querySelectorAll("[data-chapter-title]")].map((item) => withoutNumber(item.textContent));
const lastDelete = () => element("[data-last-delete]")?.textContent;
const list = () => [...document.querySelectorAll("[data-local-recovery-text]")].map((item) => item.textContent.trim());
const isEmpty = () => element(".no-chapter-line") !== null && element("[data-manuscript-editor]")?.checkVisibility() !== true
  && element(".editor-panel h2")?.checkVisibility() !== true;
/** What the author sees of the Chapter. */
const seen = (page: Workspace) => isEmpty() ? "no Chapter" : `${page.shown().title}: ${page.shown().body}`;
const quiet = async () => {
  await expect.poll(() => element("[aria-busy]"), { timeout: 8_000 }).toBeNull();
  await frames(3);
};
const held = (page: Workspace, name: string) => expect.poll(() => page.server.isHeld(name)).toBe(true);
const saved = (page: Workspace, title: string, body: string, alert?: string) => expect.poll(() => ({ ...page.ready(), save: page.saveState() }),
  { timeout: 8_000 }).toEqual({ title, body, editable: true, alert, save: "saved" });
const open = (prepare: (server: Server) => void = () => {}) => openWorkspace((server) => {
  Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true, sessionBases: true });
  prepare(server);
});
const confirms = async (chapter: string) => {
  await click(`[data-chapter-menu="${chapter}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
};
/** The author deletes `chapter`, and the command waits. Gives what the page shows one frame after the confirm. */
const deletes = async (page: Workspace, chapter: string) => {
  page.server.hold(DELETE(chapter));
  await confirms(chapter);
  await frames(1);
  return seen(page);
};
const onlyC = (server: Server) => {
  for (const id of [CHAPTER, CHAPTER_B]) Reflect.deleteProperty(server.texts, id);
  server.moveTo(CHAPTER_C);
};

const NEXT: Record<string, { deleted: string; opened?: string; next: string; prepare?: (server: Server) => void }> = {
  "the one after it": { deleted: CHAPTER, next: "Chapter B: Beta" },
  "the one before the last one": { deleted: CHAPTER_C, opened: "Chapter C", next: "Chapter B: Beta" },
  "the first one of a later Volume, after an empty Volume": { deleted: CHAPTER_B, opened: "Chapter B", next: "Chapter C: Gamma", prepare: (server) => {
    server.laterVolumes.push({ id: VOLUMES[0]!, title: "Empty" }, { id: VOLUMES[1]!, title: "Later" });
    server.volumeOf[CHAPTER_C] = VOLUMES[1]!;
  } },
};
it.each(Object.keys(NEXT))("shows %s at the confirm, and the answer changes nothing", async (name) => {
  const { deleted, opened, next, prepare } = NEXT[name]!;
  const page = await open(prepare);
  for (const chapter of [CHAPTER_B, CHAPTER_C]) await page.copy(chapter);
  if (opened !== undefined) {
    await userEvent.click(page.button(deleted));
    await page.opened(opened);
    await quiet();
  }
  const before = page.server.switches.length;
  expect(await deletes(page, deleted)).toBe(next);
  expect(page.shown().editable).toBe(true);
  await held(page, DELETE(deleted));
  const drawn = eachFrame(() => seen(page));
  page.server.release(DELETE(deleted));
  await page.opened(next.split(":")[0]!);
  await quiet();
  expect({ drawn: drawn(), switches: page.server.switches.length - before, alert: page.shown().alert, lastDelete: lastDelete()?.startsWith("已删除") })
    .toEqual({ drawn: [next], switches: 0, alert: undefined, lastDelete: true });
});

const BACK: Record<string, () => Promise<unknown>> = { "⌘Z": undo, "撤销": () => click("[data-undo-delete]") };
it.each(["⌘Z", "撤销"])("shows the page with no Chapter at the confirm for the only one, and %s before the answer gives it back", async (way) => {
  const page = await open(onlyC);
  expect(await deletes(page, CHAPTER_C)).toBe("no Chapter");
  expect([document.title.includes("Chapter C"), lastDelete()]).toEqual([false, "已删除“第3章 Chapter C”。撤销"]);
  await held(page, DELETE(CHAPTER_C));
  await BACK[way]!();
  await frames(1);
  const drawn = eachFrame(() => seen(page));
  page.server.release(DELETE(CHAPTER_C));
  await expect.poll(() => page.server.texts[CHAPTER_C]?.body).toBe("Gamma");
  await saved(page, "Chapter C", "Gamma");
  await quiet();
  expect({ drawn: drawn(), rows: rows() }).toEqual({ drawn: ["Chapter C: Gamma"], rows: ["Chapter C"] });
});
it("keeps the page with no Chapter through the answer", async () => {
  const page = await open(onlyC);
  await deletes(page, CHAPTER_C);
  const drawn = eachFrame(() => seen(page));
  page.server.release(DELETE(CHAPTER_C));
  await expect.poll(() => page.root.dataset.bootState).toBe("empty-project-ready");
  await quiet();
  expect(drawn()).toEqual(["no Chapter"]);
});

it("shows the title of a Chapter with no copy at the confirm, and its text at its read", async () => {
  const page = await open();
  page.server.hold(READ_B);
  expect(await deletes(page, CHAPTER)).toBe("Chapter B: ");
  expect([page.shown().editable, page.footer()]).toEqual([false, "正在打开本章…"]);
  await held(page, READ_B);
  page.server.release(READ_B);
  // The answer of the delete is still away.
  await expect.poll(page.shown).toMatchObject({ title: "Chapter B", body: "Beta", editable: true });
  expect(page.server.isHeld(DELETE(CHAPTER))).toBe(true);
  page.server.release(DELETE(CHAPTER));
  await saved(page, "Chapter B", "Beta");
});

it("saves the letters of the deleted Chapter before the delete, and gives them back with it", async () => {
  const page = await open();
  await page.copy(CHAPTER_B);
  page.stopIdle();
  await page.typeAtEnd("!");
  expect(await deletes(page, CHAPTER)).toBe("Chapter B: Beta");
  await held(page, DELETE(CHAPTER));
  expect(page.server.texts[CHAPTER]!.body).toBe("Base!");
  page.stopIdle(false);
  page.server.release(DELETE(CHAPTER));
  await saved(page, "Chapter B", "Beta");
  await click("[data-undo-delete]");
  await quiet();
  await userEvent.click(page.button(CHAPTER));
  await saved(page, "Chapter A", "Base!");
  expect(list()).toEqual([]);
});

it("keeps the editor with an open composition, and shows the next Chapter at its end", async () => {
  const page = await open();
  await page.copy(CHAPTER_B);
  await page.typeAtEnd("!");
  const editor = page.editor();
  editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  page.server.hold(DELETE(CHAPTER));
  // A click ends a composition, so the press here is a call of the control.
  for (const row of [`[data-chapter-menu="${CHAPTER}"]`, '[data-menu-row="delete"]', "[data-confirm-delete-chapter]"]) {
    await expect.poll(() => element(row)).not.toBeNull();
    element(row)!.click();
  }
  await frames(5);
  expect([seen(page), page.server.requests.includes(DELETE(CHAPTER)), rows()]).toEqual(["Chapter A: Base!", false, ["Chapter B", "Chapter C"]]);
  editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
  await expect.poll(() => seen(page)).toBe("Chapter B: Beta");
  await held(page, DELETE(CHAPTER));
  expect(page.server.texts[CHAPTER]!.body).toBe("Base!");
  page.server.release(DELETE(CHAPTER));
  await saved(page, "Chapter B", "Beta");
});

it.each(["the open answers", "the open fails one time"])("saves a letter from before the answer in the Chapter that shows: %s", async (name) => {
  const page = await open();
  await page.copy(CHAPTER_B);
  await deletes(page, CHAPTER);
  await held(page, DELETE(CHAPTER));
  await page.typeAtEnd("!");
  expect(seen(page)).toBe("Chapter B: Beta!");
  const drawn = eachFrame(() => seen(page));
  if (name === "the open fails one time") {
    page.server.refuse.add(`GET ${P}`);
    page.stopIdle();
    page.server.release(DELETE(CHAPTER));
    await expect.poll(() => page.server.requests.filter((request) => request === `GET ${P}`).length > 0 && page.idles() > 0).toBe(true);
    page.server.refuse.clear();
    page.stopIdle(false);
    page.runIdle();
  } else page.server.release(DELETE(CHAPTER));
  await saved(page, "Chapter B", "Beta!");
  expect({ drawn: drawn(), stored: page.server.texts[CHAPTER_B]!.body, list: list() }).toEqual({ drawn: ["Chapter B: Beta!"], stored: "Beta!", list: [] });
});

it.each([["has an open suggestion", false], ["has none, and the page does not know it", true]] as const)(
  "takes input before the answer as at a click when the next Chapter %s", async (_name, editable) => {
    const page = await open((server) => { if (!editable) server.lists[CHAPTER_B] = "018f0000-0000-7001-8000-000000274303"; });
    await deletes(page, CHAPTER);
    await held(page, DELETE(CHAPTER));
    await expect.poll(() => page.server.answered.includes(openProposals(CHAPTER_B))).toBe(true);
    await frames(5);
    expect([seen(page), page.shown().editable, page.footer()]).toEqual(["Chapter B: Beta", editable, editable ? "" : "正在打开本章…"]);
    page.server.release(DELETE(CHAPTER));
    await page.opened("Chapter B");
  });

const FAILURES: Record<string, (server: Server) => void> = {
  "a conflict": (server) => { server.treeElsewhere(); },
  "a refusal": (server) => { server.routes.set(DELETE(CHAPTER), () => jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404)); server.deleteChapter = false; },
  "no answer": (server) => { server.routes.set(DELETE(CHAPTER), () => { throw new TypeError("Failed to fetch"); }); server.deleteChapter = false; },
};
it.each(Object.keys(FAILURES).flatMap((name) => ["", "!"].map((letter) => [name, letter] as const)))(
  "gives the row back after %s, and goes back only with no letter in the next Chapter: %s", async (name, letter) => {
    const page = await open();
    await page.copy(CHAPTER_B);
    FAILURES[name]!(page.server);
    expect(await deletes(page, CHAPTER)).toBe("Chapter B: Beta");
    await held(page, DELETE(CHAPTER));
    if (letter !== "") await page.typeAtEnd(letter);
    page.server.release(DELETE(CHAPTER));
    await expect.poll(rows, { timeout: 8_000 }).toEqual(["Chapter A", "Chapter B", "Chapter C"]);
    if (letter === "") await saved(page, "Chapter A", "Base", "无法删除章节。");
    else await expect.poll(() => [seen(page), page.saveState(), page.server.texts[CHAPTER_B]!.body], { timeout: 8_000 }).toEqual(["Chapter B: Beta!", "saved", "Beta!"]);
    await quiet();
    expect([seen(page), lastDelete(), page.server.switches]).toEqual([letter === "" ? "Chapter A: Base" : "Chapter B: Beta!", undefined,
      letter === "" ? [] : [[CHAPTER, CHAPTER_B]]]);
    // The sentence stays through the open of the next Chapter, until the next act of the author.
    expect(page.shown().alert).toBe("无法删除章节。");
    await page.typeAtEnd("?");
    expect(page.shown().alert).toBeUndefined();
  });

it("stays in the Chapter that shows when the Server opened another one", async () => {
  const page = await open();
  await page.copy(CHAPTER_B);
  await deletes(page, CHAPTER);
  await held(page, DELETE(CHAPTER));
  // Another browser moved Chapter C before Chapter B.
  const { [CHAPTER_B]: text } = page.server.texts;
  Reflect.deleteProperty(page.server.texts, CHAPTER_B);
  page.server.texts[CHAPTER_B] = text!;
  const drawn = eachFrame(() => seen(page));
  page.server.release(DELETE(CHAPTER));
  await saved(page, "Chapter B", "Beta");
  await quiet();
  expect([drawn(), page.server.switches]).toEqual([["Chapter B: Beta"], [[CHAPTER_C, CHAPTER_B]]]);
});

it.each(["the answer", "the reads after the answer"])("shows the deleted Chapter again at ⌘Z before %s, with its text and the caret", async (step) => {
  const page = await open();
  await page.copy(CHAPTER_B);
  await userEvent.click(page.editor().querySelector("p")!);
  await userEvent.keyboard("{Meta>}{ArrowLeft}{/Meta}{ArrowRight>2/}!");
  expect(await deletes(page, CHAPTER)).toBe("Chapter B: Beta");
  await held(page, DELETE(CHAPTER));
  if (step !== "the answer") {
    page.server.hold(`GET ${P}`);
    page.server.release(DELETE(CHAPTER));
    await held(page, `GET ${P}`);
  }
  const atPress = await frameOfUndo(() => [seen(page), rows()]);
  const typed = step === "the answer" ? "?" : "";
  if (typed !== "") await userEvent.keyboard(typed);
  const drawn = eachFrame(() => seen(page));
  for (const name of [DELETE(CHAPTER), `GET ${P}`]) page.server.release(name);
  await saved(page, "Chapter A", `Ba!${typed}se`);
  await quiet();
  expect({ atPress, drawn: drawn(), stored: page.server.texts[CHAPTER]!.body, list: list(), rows: rows() }).toEqual({
    atPress: ["Chapter A: Ba!se", ["Chapter A", "Chapter B", "Chapter C"]], drawn: [`Chapter A: Ba!${typed}se`], stored: `Ba!${typed}se`, list: [],
    rows: ["Chapter A", "Chapter B", "Chapter C"] });
});

it.each(["the answer", "the reads after the answer"])("takes ⌘Z of the delete away at ⇧⌘Z before %s, and no Undo goes", async (step) => {
  const page = await open();
  await page.copy(CHAPTER_B);
  await deletes(page, CHAPTER);
  await held(page, DELETE(CHAPTER));
  if (step !== "the answer") {
    page.server.hold(`GET ${P}`);
    page.server.release(DELETE(CHAPTER));
    await held(page, `GET ${P}`);
  }
  const back = await frameOfUndo(() => seen(page));
  const again = await frameOfUndo(() => [seen(page), rows()], redo);
  const drawn = eachFrame(() => seen(page));
  for (const name of [DELETE(CHAPTER), `GET ${P}`]) page.server.release(name);
  await saved(page, "Chapter B", "Beta");
  await quiet();
  expect({ back, again, drawn: drawn(), undos: page.server.requests.filter((name) => name === UNDO), rows: rows() }).toEqual({ back: "Chapter A: Base",
    again: ["Chapter B: Beta", ["Chapter B", "Chapter C"]], drawn: ["Chapter B: Beta"], undos: [], rows: ["Chapter B", "Chapter C"] });
});

it("takes a ⌘Z that waits away at ⇧⌘Z, and then the one of the delete", async () => {
  const page = await open();
  await page.copy(CHAPTER_B);
  await page.typeAtEnd("!");
  await deletes(page, CHAPTER);
  await held(page, DELETE(CHAPTER));
  const steps = [];
  for (const press of [undo, undo, redo, redo]) {
    await press();
    await frames(1);
    steps.push(seen(page));
  }
  page.server.release(DELETE(CHAPTER));
  await saved(page, "Chapter B", "Beta");
  await quiet();
  expect(page.server.requests.includes(UNDO)).toBe(false);
  expect(steps).toEqual(["Chapter A: Base!", "Chapter A: Base!", "Chapter A: Base!", "Chapter B: Beta"]);
});

it("does not take an earlier act back as the delete at ⌘Z when the page has no Author Action of the delete", async () => {
  const page = await open();
  await page.copy(CHAPTER_B);
  await click("[data-add-chapter]");
  await click("[data-create-volume-action]");
  await userEvent.keyboard("New{Enter}");
  await expect.poll(() => page.server.answered.includes(`POST ${P}/volumes`)).toBe(true);
  await quiet();
  // The answer is lost, and the read of the tree shows the delete.
  page.server.deleteChapter = false;
  page.server.routes.set(DELETE(CHAPTER), () => { page.server.deleteElsewhere(CHAPTER); throw new TypeError("Failed to fetch"); });
  page.server.hold(`GET ${P}`);
  await confirms(CHAPTER);
  await expect.poll(() => page.server.requests.filter((name) => name === DELETE(CHAPTER)).length, { timeout: 10_000 }).toBe(3);
  await held(page, `GET ${P}`);
  await frames(5);
  const atPress = await frameOfUndo(() => [seen(page), rows()]);
  page.server.release(`GET ${P}`);
  await quiet();
  expect(atPress).toEqual(["Chapter B: Beta", ["Chapter B", "Chapter C"]]);
});

it("takes a letter in the next Chapter back first at ⌘Z, and then the delete", async () => {
  const page = await open();
  await page.copy(CHAPTER_B);
  await deletes(page, CHAPTER);
  await held(page, DELETE(CHAPTER));
  await page.typeAtEnd("!");
  await undo();
  const first = seen(page);
  await undo();
  const second = seen(page);
  page.server.release(DELETE(CHAPTER));
  await saved(page, "Chapter A", "Base");
  expect([first, second, page.server.texts[CHAPTER_B]!.body]).toEqual(["Chapter B: Beta", "Chapter A: Base", "Beta"]);
});

it("gives the row back at 撤销 before the answer, and stays in the next Chapter", async () => {
  const page = await open();
  await page.copy(CHAPTER_B);
  await deletes(page, CHAPTER);
  await held(page, DELETE(CHAPTER));
  const drawn = eachFrame(() => seen(page));
  await click("[data-undo-delete]");
  await frames(1);
  const atPress = [rows(), lastDelete()];
  page.server.release(DELETE(CHAPTER));
  await expect.poll(() => page.server.requests.includes(restoreOf(CHAPTER))).toBe(true);
  await saved(page, "Chapter B", "Beta");
  await quiet();
  expect({ atPress, drawn: drawn(), rows: rows() }).toEqual({ atPress: [["Chapter A", "Chapter B", "Chapter C"], undefined], drawn: ["Chapter B: Beta"],
    rows: ["Chapter A", "Chapter B", "Chapter C"] });
});

it("shows the Chapter of a click directly after the delete, and the next one does not come back", async () => {
  const page = await open();
  for (const chapter of [CHAPTER_B, CHAPTER_C]) await page.copy(chapter);
  await deletes(page, CHAPTER);
  // The Chapter that shows is no other one, so the row 已删除 stays.
  await userEvent.click(page.button(CHAPTER_B));
  expect(lastDelete()).toBe("已删除“第1章 Chapter A”。撤销");
  await userEvent.click(page.button(CHAPTER_C));
  const drawn = eachFrame(() => seen(page));
  await held(page, DELETE(CHAPTER));
  page.server.release(DELETE(CHAPTER));
  await saved(page, "Chapter C", "Gamma");
  await quiet();
  expect([drawn(), page.server.switches]).toEqual([["Chapter C: Gamma"], [[CHAPTER_B, CHAPTER_C]]]);
});

it("shows the next one that is left at each of two deletes, with the letters of each one", async () => {
  const page = await open();
  for (const chapter of [CHAPTER_B, CHAPTER_C]) await page.copy(chapter);
  await deletes(page, CHAPTER);
  await held(page, DELETE(CHAPTER));
  await page.typeAtEnd("!");
  expect(await deletes(page, CHAPTER_B)).toBe("Chapter C: Gamma");
  await page.typeAtEnd("?");
  const drawn = eachFrame(() => seen(page));
  page.server.release(DELETE(CHAPTER));
  await held(page, DELETE(CHAPTER_B));
  expect(page.server.texts[CHAPTER_B]!.body).toBe("Beta!");
  page.server.release(DELETE(CHAPTER_B));
  await saved(page, "Chapter C", "Gamma?");
  await quiet();
  expect({ drawn: drawn(), list: list(), rows: rows() }).toEqual({ drawn: ["Chapter C: Gamma?"], list: [], rows: ["Chapter C"] });
  await click("[data-undo-delete]");
  await quiet();
  await userEvent.click(page.button(CHAPTER_B));
  await saved(page, "Chapter B", "Beta!");
});

it("shows the second deleted Chapter again at ⌘Z before the first answer", async () => {
  const page = await open();
  for (const chapter of [CHAPTER_B, CHAPTER_C]) await page.copy(chapter);
  await deletes(page, CHAPTER);
  await held(page, DELETE(CHAPTER));
  expect(await deletes(page, CHAPTER_B)).toBe("Chapter C: Gamma");
  const atPress = await frameOfUndo(() => [seen(page), rows()]);
  const drawn = eachFrame(() => seen(page));
  page.server.release(DELETE(CHAPTER));
  await held(page, DELETE(CHAPTER_B));
  page.server.release(DELETE(CHAPTER_B));
  await expect.poll(() => page.server.answered.includes(UNDO), { timeout: 8_000 }).toBe(true);
  await saved(page, "Chapter B", "Beta");
  await quiet();
  expect({ atPress, drawn: drawn(), rows: rows() }).toEqual({ atPress: ["Chapter B: Beta", ["Chapter B", "Chapter C"]], drawn: ["Chapter B: Beta"],
    rows: ["Chapter B", "Chapter C"] });
});

it("keeps the editor until the answer of a decision from before the delete, and shows the next Chapter after it", async () => {
  const page = await start(ONE, (server) => { server.deleteChapter = true; });
  await page.copy(CHAPTER_B);
  page.server.hold(ROUTES.accept);
  await click("[data-proposal-accept]");
  await held(page, ROUTES.accept);
  expect(await deletes(page, CHAPTER)).toBe("Chapter A: First new.\nSecond\nThird");
  // A letter from after the confirm is for no Chapter of the Server.
  await page.typeAtEnd("!");
  page.server.release(ROUTES.accept);
  await held(page, DELETE(CHAPTER));
  expect([seen(page), page.server.texts[CHAPTER]!.body]).toEqual(["Chapter B: Beta", "First new.\nSecond\nThird"]);
  page.server.release(DELETE(CHAPTER));
  await page.opened("Chapter B");
  await expect.poll(list).toEqual(["First new.\nSecond\nThird!"]);
});

it("shows the next Chapter at the confirm during a Run, and the Run goes on", async () => {
  const page = await open((server) => { Object.assign(server, { assistance: true, acceptRuns: true, admitRuns: true }); });
  await page.copy(CHAPTER_B);
  await click("textarea");
  await userEvent.keyboard("ask{Enter}");
  await expect.poll(() => page.server.run?.status).toBe("claimed");
  const run = page.server.run!.run_id;
  await expect.poll(() => page.server.answered.includes(`GET ${P}/agent-runs/${run}`)).toBe(true);
  expect(await deletes(page, CHAPTER)).toBe("Chapter B: Beta");
  await held(page, DELETE(CHAPTER));
  page.server.release(DELETE(CHAPTER));
  await saved(page, "Chapter B", "Beta");
  expect([page.server.requests.filter((name) => name.endsWith("/cancel")), page.server.run!.status]).toEqual([[], "claimed"]);
});

it("shows the next Chapter at the confirm of the delete of a new Chapter that waits for its create", async () => {
  const page = await open();
  await page.copy(CHAPTER_C);
  const create = `POST ${P}/volumes/${VOLUME}/chapters`;
  page.server.hold(create);
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await userEvent.keyboard("New{Enter}");
  await expect.poll(() => seen(page)).toBe("New: ");
  const id = [...document.querySelectorAll<HTMLElement>("[data-chapter-title]")].at(-1)!.dataset.chapterId!;
  expect(await deletes(page, id)).toBe("Chapter C: Gamma");
  page.server.release(create);
  await held(page, DELETE(id));
  page.server.release(DELETE(id));
  await saved(page, "Chapter C", "Gamma");
  expect(page.server.requests.filter((name) => name === SWITCH || name === AUTHOR_EDITS)).toEqual([SWITCH]);
});

it.each(["", "!"])("takes a delete of a Chapter during its open, and saves its letters first: %s", async (letter) => {
  const page = await open();
  for (const chapter of [CHAPTER_B, CHAPTER_C]) await page.copy(chapter);
  page.server.hold(SWITCH);
  await userEvent.click(page.button(CHAPTER_B));
  await held(page, SWITCH);
  if (letter !== "") await page.typeAtEnd(letter);
  expect(await deletes(page, CHAPTER_B)).toBe("Chapter C: Gamma");
  const drawn = eachFrame(() => [seen(page), page.shown().alert ?? ""]);
  await frames(5);
  expect(page.server.requests.includes(DELETE(CHAPTER_B))).toBe(false);
  page.server.release(SWITCH);
  await held(page, DELETE(CHAPTER_B));
  expect(page.server.texts[CHAPTER_B]!.body).toBe(`Beta${letter}`);
  page.server.release(DELETE(CHAPTER_B));
  await saved(page, "Chapter C", "Gamma");
  await quiet();
  expect({ drawn: drawn(), list: list(), rows: rows() }).toEqual({ drawn: [["Chapter C: Gamma", ""]], list: [], rows: ["Chapter A", "Chapter C"] });
});

it("shows the next Chapter after a delete whose open fails", async () => {
  const page = await open();
  for (const chapter of [CHAPTER_B, CHAPTER_C]) await page.copy(chapter);
  page.server.routes.set(SWITCH, () => { page.server.routes.delete(SWITCH); return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404); });
  page.server.hold(SWITCH);
  await userEvent.click(page.button(CHAPTER_B));
  await held(page, SWITCH);
  await deletes(page, CHAPTER_B);
  const drawn = eachFrame(() => [seen(page), page.shown().alert ?? ""]);
  page.server.release(SWITCH);
  await held(page, DELETE(CHAPTER_B));
  page.server.release(DELETE(CHAPTER_B));
  await saved(page, "Chapter C", "Gamma");
  await quiet();
  expect([drawn(), rows()]).toEqual([[["Chapter C: Gamma", ""]], ["Chapter A", "Chapter C"]]);
});

it("shows a Chapter that the author clicks during the open of a deleted one", async () => {
  const page = await open();
  for (const chapter of [CHAPTER_B, CHAPTER_C]) await page.copy(chapter);
  page.server.hold(SWITCH);
  await userEvent.click(page.button(CHAPTER_B));
  await held(page, SWITCH);
  await page.typeAtEnd("!");
  await deletes(page, CHAPTER_B);
  await userEvent.click(page.button(CHAPTER));
  const drawn = eachFrame(() => seen(page));
  page.server.release(SWITCH);
  await held(page, DELETE(CHAPTER_B));
  expect(page.server.texts[CHAPTER_B]!.body).toBe("Beta!");
  page.server.release(DELETE(CHAPTER_B));
  await saved(page, "Chapter A", "Base");
  await quiet();
  expect([drawn(), list()]).toEqual([["Chapter A: Base"], []]);
});

it("keeps a click with an open composition until the end of a delete that waits for that one", async () => {
  const page = await open();
  await page.copy(CHAPTER_B);
  const editor = page.editor();
  editor.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  page.server.hold(DELETE(CHAPTER_C));
  // A click ends a composition, so each press here is a call of the control.
  for (const row of [`[data-chapter-menu="${CHAPTER_C}"]`, '[data-menu-row="delete"]', "[data-confirm-delete-chapter]"]) {
    await expect.poll(() => element(row)).not.toBeNull();
    element(row)!.click();
  }
  page.button(CHAPTER_B).click();
  await frames(5);
  expect([seen(page), page.shown().alert]).toEqual(["Chapter A: Base", undefined]);
  editor.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
  await held(page, DELETE(CHAPTER_C));
  page.server.release(DELETE(CHAPTER_C));
  await saved(page, "Chapter B", "Beta");
  expect(rows()).toEqual(["Chapter A", "Chapter B"]);
});

it("takes a delete of a Volume during the open of a Chapter", async () => {
  const page = await open((server) => { server.laterVolumes.push({ id: VOLUMES[0]!, title: "Empty" }); });
  await page.copy(CHAPTER_B);
  page.server.hold(SWITCH);
  await userEvent.click(page.button(CHAPTER_B));
  await held(page, SWITCH);
  await click(`[data-create-chapter-menu="${VOLUMES[0]!}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-volume]");
  await frames(1);
  expect([lastDelete(), page.shown().alert]).toEqual(["已删除“Empty”。撤销", undefined]);
  page.server.release(SWITCH);
  await saved(page, "Chapter B", "Beta");
  await expect.poll(() => page.server.answered.includes(`DELETE ${P}/volumes/${VOLUMES[0]!}`)).toBe(true);
});

it("keeps 本地恢复内容 on the page when the only Chapter goes", async () => {
  const page = await open(onlyC);
  page.server.editRefusal = "invalid_selection";
  await page.typeAtEnd("?");
  await expect.poll(list).toHaveLength(1);
  page.server.editRefusal = undefined;
  await quiet();
  const texts = list();
  await deletes(page, CHAPTER_C);
  const visible = () => [element(".no-chapter-line") !== null, [...document.querySelectorAll("[data-local-recovery-text]")].filter((item) => item.checkVisibility()).length];
  expect(visible()).toEqual([true, 1]);
  page.server.release(DELETE(CHAPTER_C));
  await expect.poll(() => page.root.dataset.bootState).toBe("empty-project-ready");
  await expect.poll(visible).toEqual([true, 1]);
  expect(list()).toEqual(texts);
});

it("shows the next Chapter at the end of a composition in a new Chapter that the author deleted", async () => {
  const page = await open();
  await page.copy(CHAPTER_C);
  const create = `POST ${P}/volumes/${VOLUME}/chapters`;
  page.server.hold(create);
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await userEvent.keyboard("New{Enter}");
  await expect.poll(() => seen(page)).toBe("New: ");
  const id = [...document.querySelectorAll<HTMLElement>("[data-chapter-title]")].at(-1)!.dataset.chapterId!;
  await userEvent.keyboard("n");
  page.editor().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  for (const row of [`[data-chapter-menu="${id}"]`, '[data-menu-row="delete"]', "[data-confirm-delete-chapter]"]) {
    await expect.poll(() => element(row)).not.toBeNull();
    element(row)!.click();
  }
  await frames(3);
  expect(seen(page)).toBe("New: n");
  const drawn = eachFrame(() => seen(page));
  page.editor().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
  await expect.poll(() => seen(page)).toBe("Chapter C: Gamma");
  page.server.release(create);
  await saved(page, "Chapter C", "Gamma");
  await quiet();
  expect(drawn()).toEqual(["New: n", "Chapter C: Gamma"]);
});
