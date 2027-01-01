import { afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { CHAPTER_B, CHAPTER_C, P, UNDO, VOLUME, openWorkspace, restoreOf, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { click, element } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { editInOtherTab } from "./other-page-lock.ts";
import { CHAPTER, PROJECT, jsonResponse } from "./scenario.ts";
import { count, undo } from "./undo-decision-page.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// docs/design/ui-standards.md, "Manuscript tree": the author drags a Chapter to another place (#2658).
useArrivalWorkspace();
beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});
beforeEach(async () => { await browser.viewport(1440, 860); });
afterEach(async () => { await applyTrustedInput({ operation: "pointer_up" }); });

type Page = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Page["server"];
const VOLUME_B = "018f0000-0000-7001-8000-000000265801";
const VOLUME_C = "018f0000-0000-7001-8000-000000265802";
const [D, E] = ["018f0000-0000-7001-8000-000000265803", "018f0000-0000-7001-8000-000000265804"];
const patch = (id: string) => `PATCH ${P}/chapters/${id}`;
const text = (title: string, index = 0) => ({ revision: `018f0000-0000-7001-8000-00000026${String(5900 + index)}`, title, body: title });
/** Volume A has the Chapters A, B, and C, Volume B has D and E, and Volume C has none. The open Chapter is A. */
const start = (prepare: (server: Server) => void = () => {}) => openWorkspace((server) => {
  Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true });
  server.laterVolumes.push({ id: VOLUME_B, title: "Volume B" }, { id: VOLUME_C, title: "Volume C" });
  Object.assign(server.texts, { [D]: text("D"), [E]: text("E", 1) });
  Object.assign(server.volumeOf, { [D]: VOLUME_B, [E]: VOLUME_B });
  prepare(server);
});
const short = (title: string | null | undefined) => title?.replace(/^(Chapter|Volume) /, "") ?? "✎";
/** Each Volume that shows its Chapters, as `A: A B C`, and a closed one as `B`. */
const tree = () => [...document.querySelectorAll<HTMLElement>("li[data-volume-id]")].map((volume) =>
  short(volume.querySelector("[data-volume-title]")?.textContent) + (volume.dataset.volumeExpanded === "false" ? ""
    : `: ${[...volume.querySelectorAll(":scope > ul > li")].map((row) => short(withoutNumber(row.querySelector("[data-chapter-title]")?.textContent))).join(" ")}`));
const served = ({ server }: Page) => [undefined, VOLUME_B, VOLUME_C].map((volume, index) =>
  `${"ABC"[index]}: ${Object.keys(server.texts).filter((id) => server.volumeOf[id] === volume).map((id) => short(server.texts[id]!.title)).join(" ")}`);
const FIRST = ["A: A B C", "B: D E", "C: "];
const titleOf = (id: string) => `button[data-chapter-title][data-chapter-id="${id}"]`;
const rowOf = (id: string) => element(`li[data-chapter-id="${id}"]`) ?? element(`li[data-volume-id="${id}"] > .volume-row`)!;
const move = (x: number, y: number) => applyTrustedInput({ operation: "pointer_move", selector: "nav", x, y });
const down = (id: string) => applyTrustedInput({ operation: "pointer_down", selector: titleOf(id) });
const up = () => applyTrustedInput({ operation: "pointer_up" });
/** Moves the pointer onto the row of an item, at `part` of its height. */
const over = async (id: string, part: number) => {
  const box = rowOf(id).getBoundingClientRect();
  await move(box.left + 100, box.top + box.height * part);
};
const card = () => withoutNumber(element(".chapter-drag-card")?.textContent);
const line = () => element(".chapter-drop-line")?.getBoundingClientRect();
const commands = ({ server }: Page) => server.requests.filter((name) => name.startsWith("PATCH "));
const quiet = () => expect.poll(() => element("nav[aria-busy]")).toBeNull();
const sentence = () => element("[data-rename-chapter-error]")?.textContent;
const nothingStays = () => [card(), line(), element("[data-dragged]")];
const NOTHING = [undefined, undefined, null];
async function drop(id: string, on: string, part: number) {
  await down(id);
  await over(on, part);
  await up();
}

it("shows the title at the pointer, the earlier place in grey, and a line where the Chapter goes", async () => {
  await start();
  await down(CHAPTER_B);
  await over(D, 0.8);
  const box = rowOf(D).getBoundingClientRect();
  const pointer = { x: box.left + 100, y: box.top + box.height * 0.8 };
  const shown = element(".chapter-drag-card")!;
  const at = shown.getBoundingClientRect();
  const title = document.createRange();
  title.selectNodeContents(element(titleOf(D))!);
  const own = line()!;
  const color = (variable: string) => {
    const probe = Object.assign(document.createElement("i"), { style: `color: var(${variable})` });
    document.body.append(probe);
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  };
  expect({ card: shown.textContent, below: at.top > pointer.y, under: at.left < pointer.x && at.right > pointer.x,
    row: getComputedStyle(element(titleOf(CHAPTER_B))!).color, height: own.height,
    middle: Math.round((own.top + own.bottom) / 2 - box.bottom), ink: getComputedStyle(element(".chapter-drop-line")!).backgroundColor,
    left: Math.round(own.left + parseFloat(getComputedStyle(element(".chapter-drop-line")!).paddingLeft) - title.getBoundingClientRect().left) })
    .toEqual({ card: "第2章 Chapter B", below: true, under: true, row: color("--faint"), height: 2, middle: 0, ink: color("--ink"), left: 0 });
  // The line is before the first Chapter too.
  await over(D, 0.2);
  expect(Math.round(line()!.top + 1 - rowOf(D).getBoundingClientRect().top)).toBe(0);
  await userEvent.keyboard("{Escape}");
  expect(nothingStays()).toEqual(NOTHING);
});

it("opens a Chapter at a press that moves less than 4 px, and none after a drag", async () => {
  const page = await start();
  const box = element(titleOf(CHAPTER_B))!.getBoundingClientRect();
  const [x, y] = [box.left + 3, box.top + box.height / 2];
  await down(CHAPTER_B);
  await move(x + 3, y);
  expect(card()).toBeUndefined();
  await up();
  await page.opened("Chapter B");
  await down(CHAPTER);
  await move(box.left + 3, y - 20);
  expect(card()).toBe("Chapter A");
  // The release is on the button of the press.
  await over(CHAPTER, 0.5);
  await up();
  await frames(5);
  expect([page.shown().title, tree(), commands(page)]).toEqual(["Chapter B", FIRST, []]);
  // The next click opens a Chapter again.
  await userEvent.click(page.button(CHAPTER_C));
  await page.opened("Chapter C");
});

it.each<[string, string, number, string[]]>([
  [CHAPTER_B, CHAPTER, 0.2, ["A: B A C", "B: D E", "C: "]],
  [CHAPTER_B, CHAPTER_C, 0.8, ["A: A C B", "B: D E", "C: "]],
  [CHAPTER_B, VOLUME, 0.5, ["A: B A C", "B: D E", "C: "]],
  [CHAPTER_B, VOLUME_B, 0.5, ["A: A C", "B: B D E", "C: "]],
  [CHAPTER_B, D, 0.8, ["A: A C", "B: D B E", "C: "]],
  [CHAPTER_B, E, 0.8, ["A: A C", "B: D E B", "C: "]],
  [CHAPTER_B, VOLUME_C, 0.5, ["A: A C", "B: D E", "C: B"]],
  [E, CHAPTER, 0.2, ["A: E A B C", "B: D", "C: "]],
  // The open Chapter.
  [CHAPTER, E, 0.2, ["A: B C", "B: D A E", "C: "]],
])("puts %s at the row %s at %f of its height as one act, and ⌘Z puts it back", async (id, on, part, after) => {
  const page = await start();
  await drop(id, on, part);
  expect([tree(), nothingStays()]).toEqual([after, NOTHING]);
  await quiet();
  await frames(3);
  expect([tree(), served(page), commands(page), page.shown().title]).toEqual([after, after, [patch(id)], "Chapter A"]);
  await undo();
  await expect.poll(tree).toEqual(FIRST);
  await expect.poll(() => served(page)).toEqual(FIRST);
  await quiet();
  expect([tree(), count(page, UNDO), page.shown().title]).toEqual([FIRST, 1, "Chapter A"]);
});

it.each<[string, string, number]>([["its own row", CHAPTER_B, 0.2], ["its own row", CHAPTER_B, 0.8], ["the row before it", CHAPTER, 0.8],
  ["the row after it", CHAPTER_C, 0.2]])("does nothing at a drop on %s, %s at %f, that is its present place", async (_name, on, part) => {
  const page = await start();
  await drop(CHAPTER_B, on, part);
  await undo();
  await frames(5);
  expect([tree(), commands(page), count(page, UNDO), nothingStays()]).toEqual([FIRST, [], 0, NOTHING]);
});

it("changes nothing at Esc, and at a release outside of the tree or of the window", async () => {
  const page = await start();
  await down(CHAPTER_B);
  await over(E, 0.8);
  expect(line()).toBeDefined();
  await userEvent.keyboard("{Escape}");
  expect(nothingStays()).toEqual(NOTHING);
  await up();
  const places: (readonly [string, number, number])[] = [["the text", 700, 300], ["the top row", 100, 10], ["the foot", 100, innerHeight - 5], ["outside of the window", -20, 200]];
  for (const [name, x, y] of places) {
    await down(CHAPTER_B);
    await over(E, 0.8);
    await move(x, y);
    expect([name, card(), line()]).toEqual([name, "Chapter B", undefined]);
    await up();
    expect([name, nothingStays()]).toEqual([name, NOTHING]);
  }
  // The window loses the focus.
  await down(CHAPTER_B);
  await over(E, 0.8);
  dispatchEvent(new FocusEvent("blur"));
  await frames(2);
  expect(nothingStays()).toEqual(NOTHING);
  await move(200, 300);
  await up();
  await frames(5);
  expect([tree(), commands(page), page.shown().title]).toEqual([FIRST, [], "Chapter A"]);
});

const closeVolume = async (id: string) => { await click(`[data-volume-expand="${id}"]`); };
const CLOSED = ["A: A B C", "B", "C: "];
it("opens a closed Volume after 500 ms on its row, and closes it again after Esc or a drop at another place", async () => {
  const page = await start();
  await closeVolume(VOLUME_B);
  expect(tree()).toEqual(CLOSED);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => { vi.useRealTimers(); });
  const after = async (time: number) => {
    vi.advanceTimersByTime(time);
    await frames(2);
    return tree();
  };
  // Not from a pointer that goes over the row.
  await down(CHAPTER_B);
  await over(VOLUME_B, 0.5);
  await over(VOLUME_C, 0.5);
  expect(await after(600)).toEqual(CLOSED);
  // A move on the row does not start the time again.
  await over(VOLUME_B, 0.4);
  expect(await after(300)).toEqual(CLOSED);
  await over(VOLUME_B, 0.6);
  expect(await after(199)).toEqual(CLOSED);
  expect(await after(1)).toEqual(FIRST);
  vi.useRealTimers();
  await userEvent.keyboard("{Escape}");
  await up();
  expect(tree()).toEqual(CLOSED);
  await down(CHAPTER_B);
  await over(VOLUME_B, 0.5);
  await expect.poll(tree).toEqual(FIRST);
  await over(VOLUME_C, 0.5);
  await up();
  expect(tree()).toEqual(["A: A C", "B", "C: B"]);
  await quiet();
  expect([tree(), served(page)]).toEqual([["A: A C", "B", "C: B"], ["A: A C", "B: D E", "C: B"]]);
});

it("keeps a closed Volume open after a drop in it", async () => {
  await start();
  await closeVolume(VOLUME_B);
  await down(CHAPTER_B);
  await over(VOLUME_B, 0.5);
  await expect.poll(tree).toEqual(FIRST);
  await over(D, 0.8);
  await up();
  const after = ["A: A C", "B: D B E", "C: "];
  expect(tree()).toEqual(after);
  await quiet();
  expect(tree()).toEqual(after);
  // The drop on the row before the Volume opens.
  await closeVolume(VOLUME_B);
  await drop(CHAPTER_C, VOLUME_B, 0.5);
  expect(tree()).toEqual(["A: A", "B: C D B E", "C: "]);
});

const many = (server: Server) => {
  for (let index = 0; index < 300; index += 1) {
    const id = `018f0000-0000-7001-8000-0000002670${String(index).padStart(2, "0")}`.padEnd(36, "0").slice(0, 36);
    const own = id.slice(0, 33) + String(index).padStart(3, "0");
    server.texts[own] = text(`N${index}`, index + 10);
  }
};
it("scrolls a long tree at its two edges, and follows the pointer in a tree of 300 Chapters", async () => {
  const page = await start(many);
  await expect.poll(() => document.querySelectorAll("[data-chapter-title]").length).toBe(305);
  const list = element(".tree-list")!;
  const box = list.getBoundingClientRect();
  await down(CHAPTER_B);
  await move(120, box.bottom - 60);
  await frames(5);
  expect(list.scrollTop).toBe(0);
  // The time from a move of the pointer to the line at its place. This listener is after the one of the drag.
  const times: number[] = [];
  let [from, y] = [0, 0];
  const comes = () => { from = performance.now(); };
  const drawn = () => {
    // The line is at an edge of the row below the pointer, so it is at most half a row away.
    expect(Math.abs(line()!.top + 1 - y)).toBeLessThanOrEqual(rowOf(CHAPTER).getBoundingClientRect().height / 2 + 2);
    times.push(performance.now() - from);
  };
  addEventListener("pointermove", comes, true);
  addEventListener("pointermove", drawn);
  for (y = 200; y < 600; y += 20) await move(120, y);
  removeEventListener("pointermove", comes, true);
  removeEventListener("pointermove", drawn);
  expect([times.length, Math.max(...times) < 50]).toEqual([20, true]);
  await move(120, box.bottom - 10);
  await expect.poll(() => list.scrollTop).toBeGreaterThan(400);
  const line1 = line()!;
  expect(line1.top).toBeGreaterThan(box.top);
  await move(120, box.bottom - 60);
  await frames(2);
  const stopped = list.scrollTop;
  await frames(5);
  expect(list.scrollTop).toBe(stopped);
  await move(120, box.top + 10);
  await expect.poll(() => list.scrollTop, { timeout: 8_000 }).toBe(0);
  await over(CHAPTER, 0.2);
  await up();
  expect(tree()[0]!.slice(0, 11)).toBe("A: B A C N0");
  await quiet();
  expect(commands(page)).toEqual([patch(CHAPTER_B)]);
}, 60_000);

it("keeps the text, the caret, and the letters that wait when the open Chapter moves", async () => {
  const page = await start();
  await applyTrustedInput({ operation: "click_block_end", block: 0 });
  page.server.hold(`POST ${P}/manuscript/author-edits`);
  await userEvent.keyboard("xy{ArrowLeft}");
  const editor = page.editor();
  const caret = () => [getSelection()!.anchorOffset, document.activeElement === editor, page.editor() === editor, page.shown().body];
  const before = caret();
  expect(before).toEqual([5, true, true, "Basexy"]);
  await down(CHAPTER);
  await over(D, 0.8);
  await up();
  await frames(3);
  expect([caret(), tree()]).toEqual([before, ["A: B C", "B: D A E", "C: "]]);
  await userEvent.keyboard("z");
  page.server.release(`POST ${P}/manuscript/author-edits`);
  await expect.poll(() => [page.server.texts[CHAPTER]!.body, page.saveState()]).toEqual(["Basexzy", "saved"]);
  await quiet();
  expect([served(page), page.shown().title, caret()]).toEqual([["A: B C", "B: D A E", "C: "], "Chapter A", [6, true, true, "Basexzy"]]);
  // Esc of a drag keeps the caret in the text too.
  await down(CHAPTER);
  await over(D, 0.2);
  await userEvent.keyboard("{Escape}");
  await up();
  expect(caret()).toEqual([6, true, true, "Basexzy"]);
});

const menu = async (chapter: string, row: string) => {
  await click(`[data-chapter-menu="${chapter}"]`);
  await click(`[data-menu-row="${row}"]`);
};
it.each<[string, (page: Page) => Promise<unknown>, string[], number]>([
  ["a drag", () => drop(CHAPTER_C, D, 0.2), ["A: A", "B: C D B E", "C: "], 2],
  ["a delete", async () => { await menu(CHAPTER_C, "delete"); await click("[data-confirm-delete-chapter]"); }, ["A: A", "B: D B E", "C: "], 1],
])("sends a drag after %s that waits in their order, and shows the sum at once", async (_name, act, after, moves) => {
  const page = await start((server) => { server.hold(patch(CHAPTER_C)); server.hold(`DELETE ${P}/chapters/${CHAPTER_C}`); });
  await act(page);
  await expect.poll(() => [patch(CHAPTER_C), `DELETE ${P}/chapters/${CHAPTER_C}`].some((name) => page.server.isHeld(name))).toBe(true);
  await drop(CHAPTER_B, E, 0.2);
  expect([tree(), commands(page).length]).toEqual([after, moves - 1]);
  page.server.release(patch(CHAPTER_C));
  page.server.release(`DELETE ${P}/chapters/${CHAPTER_C}`);
  await quiet();
  expect([tree(), served(page), commands(page).length]).toEqual([after, after, moves]);
});

// At the confirm of the delete, the page shows the next Chapter, and its open waits for the answer (ADR 0168).
it.each<[string, string, string[]]>([
  ["another Chapter", CHAPTER_C, ["A: B", "B: C D E", "C: "]],
  ["the Chapter that shows now", CHAPTER_B, ["A: C", "B: B D E", "C: "]],
])("sends a drag of %s directly after the delete of the open Chapter, and ⌘Z takes each one back", async (_name, dragged, after) => {
  const remove = `DELETE ${P}/chapters/${CHAPTER}`;
  const page = await start((server) => { server.sessionBases = true; server.hold(remove); });
  await page.copy(CHAPTER_B);
  await menu(CHAPTER, "delete");
  await click("[data-confirm-delete-chapter]");
  await drop(dragged, D, 0.2);
  const now = () => [page.shown().title, page.shown().body, tree()];
  expect([now(), commands(page)]).toEqual([["Chapter B", "Beta", after], []]);
  await expect.poll(() => page.server.isHeld(remove)).toBe(true);
  page.server.release(remove);
  await page.opened("Chapter B");
  await quiet();
  expect([now(), served(page), commands(page)]).toEqual([["Chapter B", "Beta", after], after, [patch(dragged)]]);
  await undo();
  await quiet();
  expect([tree(), served(page)]).toEqual([["A: B C", "B: D E", "C: "], ["A: B C", "B: D E", "C: "]]);
  await undo();
  await expect.poll(() => [tree(), served(page)]).toEqual([FIRST, FIRST]);
});
it("keeps a drag from directly after a delete that the Server refuses, and shows the open Chapter again", async () => {
  const remove = `DELETE ${P}/chapters/${CHAPTER}`;
  const page = await start((server) => {
    Object.assign(server, { sessionBases: true, deleteChapter: false });
    server.routes.set(remove, () => jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404));
    server.hold(remove);
  });
  await page.copy(CHAPTER_B);
  await menu(CHAPTER, "delete");
  await click("[data-confirm-delete-chapter]");
  await drop(CHAPTER_B, D, 0.2);
  expect([page.shown().title, tree()]).toEqual(["Chapter B", ["A: C", "B: B D E", "C: "]]);
  await expect.poll(() => page.server.isHeld(remove)).toBe(true);
  page.server.release(remove);
  const after = ["A: A C", "B: B D E", "C: "];
  await expect.poll(() => [tree(), served(page)], { timeout: 8_000 }).toEqual([after, after]);
  await quiet();
  expect([page.shown().title, page.shown().alert]).toEqual(["Chapter A", "无法删除章节。"]);
});

it("drags a new Chapter whose create waits, and a Chapter to a place beside it", async () => {
  const create = `POST ${P}/volumes/${VOLUME}/chapters`;
  const page = await start((server) => { server.hold(create); });
  await menu(CHAPTER_C, "after");
  await userEvent.keyboard("N{Enter}");
  await expect.poll(tree).toEqual(["A: A B C N", "B: D E", "C: "]);
  const own = [...document.querySelectorAll<HTMLElement>("[data-chapter-title]")].find((title) => withoutNumber(title.textContent) === "N")!.dataset.chapterId!;
  await drop(own, D, 0.2);
  await drop(CHAPTER_B, own, 0.2);
  const after = ["A: A C", "B: B N D E", "C: "];
  expect([tree(), commands(page)]).toEqual([after, []]);
  page.server.releaseAll();
  await quiet();
  await expect.poll(() => served(page)).toEqual(after);
  expect(tree()).toEqual(after);
});

it("drags no Chapter of 最近删除", async () => {
  const page = await start();
  await menu(CHAPTER_C, "delete");
  await click("[data-confirm-delete-chapter]");
  await quiet();
  await click("[data-recently-deleted-expand]");
  await applyTrustedInput({ operation: "pointer_down", selector: `[data-deleted-chapter="${CHAPTER_C}"] > span` });
  await over(D, 0.2);
  expect(nothingStays()).toEqual(NOTHING);
  await up();
  await frames(3);
  expect([tree(), commands(page), page.server.requests.includes(restoreOf(CHAPTER_C))]).toEqual([["A: A B", "B: D E", "C: "], [], false]);
});

it.each(["refuses", "gives no answer"])("puts the Chapter back with the sentence of 上移 when the Server %s", async (end) => {
  const page = await start((server) => {
    server.routes.set(patch(CHAPTER), async () => {
      if (end === "gives no answer") throw new TypeError("Failed to fetch");
      return jsonResponse({ effect: { kind: "refused", reason: "invalid_order" } });
    });
  });
  await drop(CHAPTER, D, 0.8);
  expect(tree()).toEqual(["A: B C", "B: D A E", "C: "]);
  await expect.poll(sentence, { timeout: 20_000 }).toBe(end === "refuses" ? "无法移动章节。" : "移动未确认。请重试。");
  expect([tree(), rowOf(CHAPTER).contains(element("[data-rename-chapter-error]")), page.shown().title]).toEqual([FIRST, true, "Chapter A"]);
  // The press of the next drag that changes the place ends the sentence.
  page.server.routes.delete(patch(CHAPTER));
  await drop(CHAPTER, D, 0.8);
  expect([tree(), sentence()]).toEqual([["A: B C", "B: D A E", "C: "], undefined]);
  await quiet();
  expect(served(page)).toEqual(["A: B C", "B: D A E", "C: "]);
}, 60_000);

it("takes two drags back at two presses of ⌘Z before their answers", async () => {
  const page = await start((server) => { server.hold(patch(CHAPTER_B)); });
  await drop(CHAPTER_B, D, 0.8);
  await drop(CHAPTER_C, D, 0.2);
  expect(tree()).toEqual(["A: A", "B: C D B E", "C: "]);
  await undo();
  await expect.poll(tree).toEqual(["A: A C", "B: D B E", "C: "]);
  await undo();
  await expect.poll(tree).toEqual(FIRST);
  page.server.release(patch(CHAPTER_B));
  await expect.poll(() => [count(page, UNDO), served(page)]).toEqual([2, FIRST]);
  await quiet();
  expect(tree()).toEqual(FIRST);
});

it("closes an open menu at the press, and drags on from it", async () => {
  await start();
  await click(`[data-chapter-menu="${CHAPTER}"]`);
  expect(element(".menu")).not.toBeNull();
  await down(CHAPTER_B);
  await expect.poll(() => element(".menu")).toBeNull();
  await over(D, 0.8);
  await up();
  expect(tree()).toEqual(["A: A C", "B: D B E", "C: "]);
});

it.each(["rename", "create"])("selects the text of the %s field at a drag in it, and saves the field at a drag of a row", async (kind) => {
  const page = await start();
  await menu(CHAPTER, kind === "rename" ? "rename" : "after");
  await userEvent.keyboard("New title");
  const field = () => element<HTMLInputElement>("nav form input");
  const box = field()!.getBoundingClientRect();
  await applyTrustedInput({ operation: "pointer_down", selector: "nav form input" });
  await move(box.right - 5, box.top + box.height / 2);
  expect([nothingStays(), field()!.selectionEnd! - field()!.selectionStart! > 3]).toEqual([NOTHING, true]);
  await up();
  await down(CHAPTER_B);
  await over(D, 0.8);
  expect([field(), card()]).toEqual([null, "Chapter B"]);
  await up();
  const after = [kind === "rename" ? "A: New title C" : "A: A New title C", "B: D B E", "C: "];
  expect(tree()).toEqual(after);
  await quiet();
  await expect.poll(() => served(page)).toEqual(after);
});

it("goes on when the tree changes during the drag, and drops in the tree of that moment", async () => {
  const page = await start((server) => { server.hold(patch(CHAPTER)); });
  await drop(CHAPTER, CHAPTER_C, 0.8);
  await expect.poll(() => page.server.isHeld(patch(CHAPTER))).toBe(true);
  await down(CHAPTER_B);
  await over(VOLUME_B, 0.5);
  const before = line()!.top;
  // Another tab makes a Chapter at the start of Volume B, and the tree read after the answer has it.
  const now = Object.entries(page.server.texts);
  for (const [id] of now) Reflect.deleteProperty(page.server.texts, id);
  Object.assign(page.server.texts, { [`${D.slice(0, -1)}9`]: text("X", 5), ...Object.fromEntries(now) });
  page.server.volumeOf[`${D.slice(0, -1)}9`] = VOLUME_B;
  page.server.release(patch(CHAPTER));
  await expect.poll(tree).toEqual(["A: B C A", "B: X D E", "C: "]);
  expect([card(), line()!.top]).toEqual(["Chapter B", before]);
  await over(D, 0.8);
  await up();
  expect(tree()).toEqual(["A: C A", "B: X D B E", "C: "]);
  await quiet();
  expect(served(page)).toEqual(["A: C A", "B: X D B E", "C: "]);
});

it("ends when another tab deleted the Chapter of the drag", async () => {
  const page = await start((server) => { server.hold(patch(CHAPTER)); });
  await drop(CHAPTER, CHAPTER_C, 0.8);
  await expect.poll(() => page.server.isHeld(patch(CHAPTER))).toBe(true);
  await down(CHAPTER_B);
  await over(E, 0.8);
  expect(card()).toBe("Chapter B");
  page.server.deleteElsewhere(CHAPTER_B);
  page.server.release(patch(CHAPTER));
  await expect.poll(tree).toEqual(["A: C A", "B: D E", "C: "]);
  expect(nothingStays()).toEqual(NOTHING);
  await up();
  await quiet();
  expect(commands(page)).toEqual([patch(CHAPTER)]);
});

it("does not drag at a right press, a press with ⌘, and a press on ⋯", async () => {
  const page = await start();
  const tries: (readonly [string, () => Promise<unknown>])[] = [
    ["right", () => applyTrustedInput({ operation: "pointer_down", selector: titleOf(CHAPTER_B), right: true })],
    ["⌘", async () => { await userEvent.keyboard("{Meta>}"); await down(CHAPTER_B); }],
    ["⋯", () => applyTrustedInput({ operation: "pointer_down", selector: `[data-chapter-menu="${CHAPTER_B}"]` })],
  ];
  for (const [name, press] of tries) {
    await press();
    await over(D, 0.8);
    expect([name, nothingStays()]).toEqual([name, NOTHING]);
    await applyTrustedInput({ operation: "pointer_up", ...name === "right" ? { right: true } : {} });
    if (name === "⌘") await userEvent.keyboard("{/Meta}");
    await userEvent.keyboard("{Escape}");
  }
  // The same press with no key and the left button drags.
  await down(CHAPTER_B);
  await over(D, 0.8);
  expect(card()).toBe("Chapter B");
  await userEvent.keyboard("{Escape}");
  await up();
  expect([tree(), commands(page)]).toEqual([FIRST, []]);
});

it("does not drag in a tab that does not edit, and ends a drag when another tab takes the edit", async () => {
  const page = await start();
  await down(CHAPTER_B);
  await over(D, 0.8);
  expect(card()).toBe("Chapter B");
  await editInOtherTab(PROJECT);
  await expect.poll(() => element("[data-read-only-line]")).not.toBeNull();
  expect(nothingStays()).toEqual(NOTHING);
  await up();
  await down(CHAPTER_B);
  await over(D, 0.8);
  expect(nothingStays()).toEqual(NOTHING);
  await up();
  expect([tree(), commands(page)]).toEqual([FIRST, []]);
});
