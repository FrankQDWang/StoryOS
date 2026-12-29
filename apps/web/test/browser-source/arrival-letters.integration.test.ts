import { beforeAll, expect, it, onTestFinished } from "vitest";
import { userEvent } from "vitest/browser";

import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, READ_B, SWITCH, openProposals, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { ONE, SECOND, click, suggest } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { BLOCK, CHAPTER } from "./scenario.ts";
import { eachFrame, undo } from "./undo-decision-page.ts";

// ADR 0168: a letter in a Chapter that the author clicked goes into the owner of the unsaved text at once.
useArrivalWorkspace();
beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});
type Page = Awaited<ReturnType<typeof openWorkspace>>;
const start = (setup: (server: Page["server"]) => void = () => {}) => openWorkspace((server) => {
  Object.assign(server, { acceptEdits: true, sessionBases: true });
  setup(server);
});
const list = () => [...document.querySelectorAll("[data-local-recovery-text]")].map((item) => item.textContent.trim());
const saves = (page: Page) => page.server.requests.filter((name) => name === AUTHOR_EDITS).length;
const held = (page: Page, name: string) => expect.poll(() => page.server.isHeld(name)).toBe(true);
const ends = (page: Page, title: string, body: string) => expect.poll(() => ({ ...page.ready(), save: page.saveState() }),
  { timeout: 8_000 }).toEqual({ title, body, editable: true, alert: undefined, save: "saved" });

it("saves a letter in A after a click on B and back, before the command of B", async () => {
  const page = await start();
  await page.copy(CHAPTER_B);
  page.server.hold(READ_B);
  page.button(CHAPTER_B).click();
  await held(page, READ_B);
  page.button(CHAPTER).click();
  await expect.poll(() => page.shown().title).toBe("Chapter A");
  await page.typeAtEnd("?");
  await frames(40);
  const early = { ...page.shown(), saves: saves(page) };
  page.server.release(READ_B);
  await ends(page, "Chapter A", "Base?");
  expect({ early, stored: page.server.texts[CHAPTER]!.body, switches: page.server.switches }).toEqual({
    early: { title: "Chapter A", body: "Base?", editable: true, alert: undefined, saves: 0 }, stored: "Base?", switches: [] });
});

it("saves a letter in A after a click on B and back, while the command of B is on its way", async () => {
  const page = await start();
  await page.copy(CHAPTER_B);
  page.server.hold(SWITCH);
  page.button(CHAPTER_B).click();
  await held(page, SWITCH);
  page.button(CHAPTER).click();
  await expect.poll(() => page.shown().title).toBe("Chapter A");
  await page.typeAtEnd("?");
  await frames(40);
  const early = { ...page.shown(), saves: saves(page) };
  page.server.release(SWITCH);
  await ends(page, "Chapter A", "Base?");
  expect({ early, stored: page.server.texts[CHAPTER]!.body, switches: page.server.switches }).toEqual({
    early: { title: "Chapter A", body: "Base?", editable: true, alert: undefined, saves: 0 }, stored: "Base?",
    switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER]] });
});

// The hold gives the step that the way back meets: the quiet step of A, or the read or the command of B.
it.each([
  { hold: READ_B, clicks: true, body: "Base?!" },
  { hold: READ_B, clicks: true, first: "+", body: "Base+?!" },
  { hold: READ_B, clicks: false, body: "?!Base" },
  { hold: READ_B, clicks: true, open: true, body: "Base\nSecond?!" },
  { hold: SWITCH, clicks: true, body: "Base?!" },
  { hold: SWITCH, clicks: false, body: "?!Base" },
  { hold: AUTHOR_EDITS, clicks: true, body: "Basex?!" },
])("keeps the caret in A after a click on B and back: $hold, a click in the text $clicks, a letter $first, a suggestion $open", async ({ hold, clicks, first, open, body }) => {
  const page = await start((server) => {
    if (open !== true) return;
    const blocks = [{ manuscript_block_id: BLOCK, text: "Base" }, { manuscript_block_id: SECOND, text: "Second" }];
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: "Base\nSecond" };
    suggest(server, ONE);
  });
  await page.copy(CHAPTER_B);
  page.server.hold(hold);
  if (hold === AUTHOR_EDITS) await page.typeAtEnd("x");
  page.button(CHAPTER_B).click();
  await held(page, hold);
  await userEvent.click(page.button(CHAPTER));
  await expect.poll(() => page.shown().title).toBe("Chapter A");
  await frames(1);
  if (clicks) await userEvent.click([...page.editor().querySelectorAll("p")].at(-1)!);
  if (first !== undefined) await userEvent.keyboard(first);
  page.server.release(hold);
  await expect.poll(page.ready).toMatchObject({ title: "Chapter A", editable: true });
  await expect.poll(() => page.root.querySelector("[data-arrival-no-open-suggestion]")?.getAttribute("data-arrival-no-open-suggestion")).toBe("");
  await userEvent.keyboard("?");
  await frames(5);
  await userEvent.keyboard("!");
  await expect.poll(() => [page.server.texts[CHAPTER]!.body, page.saveState()]).toEqual([body, "saved"]);
  expect(list()).toEqual([]);
});

it.each(["accept", "reject"])("takes letters in A at once after %s, a click on B and back", async (control) => {
  const page = await start((server) => { suggest(server, ONE); });
  await page.copy(CHAPTER_B);
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => [document.querySelector(`[data-proposal-${control}]`), page.saveState()]).toEqual([null, "saved"]);
  await frames(5);
  const before = page.shown().body;
  page.server.hold(READ_B);
  page.button(CHAPTER_B).click();
  await held(page, READ_B);
  await userEvent.click(page.button(CHAPTER));
  await expect.poll(() => page.shown().title).toBe("Chapter A");
  await frames(1);
  const early = page.shown().editable;
  await userEvent.click(page.editor().querySelector("p")!);
  await userEvent.keyboard("?");
  page.server.release(READ_B);
  await ends(page, "Chapter A", `${before}?`);
  expect({ early, stored: page.server.texts[CHAPTER]!.body }).toEqual({ early: true, stored: `${before}?` });
});

it("takes letters in A from the answer of its list after a decision, before B is open", async () => {
  const page = await start((server) => { suggest(server, ONE); });
  await page.copy(CHAPTER_B);
  page.server.hold(openProposals(CHAPTER));
  await click("[data-proposal-reject]");
  await held(page, openProposals(CHAPTER));
  page.server.hold(READ_B);
  page.button(CHAPTER_B).click();
  await held(page, READ_B);
  await userEvent.click(page.button(CHAPTER));
  await expect.poll(() => page.shown().title).toBe("Chapter A");
  await userEvent.click(page.editor().querySelector("p")!);
  const early = [page.shown().editable, page.footer()];
  page.server.release(openProposals(CHAPTER));
  await expect.poll(() => page.shown().editable).toBe(true);
  await userEvent.keyboard("?");
  const typed = page.shown().body;
  page.server.release(READ_B);
  await ends(page, "Chapter A", "Base?");
  expect({ early, typed }).toEqual({ early: [false, "正在打开本章…"], typed: "Base?" });
});

it("saves a letter in A when the way back from B fails one time", async () => {
  const page = await start();
  await page.copy(CHAPTER_B);
  page.server.hold(SWITCH);
  page.button(CHAPTER_B).click();
  await held(page, SWITCH);
  page.button(CHAPTER).click();
  await expect.poll(() => page.shown().title).toBe("Chapter A");
  await page.typeAtEnd("?");
  const drawn = eachFrame(page.shown);
  page.server.conflicts.add(CHAPTER);
  page.stopIdle();
  page.server.release(SWITCH);
  await expect.poll(() => [page.server.switches.length, page.idles(), saves(page)]).toEqual([2, 1, 1]);
  // The page opens B, the Chapter of the Server, behind A.
  await frames(5);
  page.server.conflicts.delete(CHAPTER);
  page.stopIdle(false);
  page.runIdle();
  await ends(page, "Chapter A", "Base?");
  await frames(2);
  expect({ drawn: drawn(), stored: page.server.texts[CHAPTER]!.body }).toEqual({ stored: "Base?",
    drawn: [{ title: "Chapter A", body: "Base?", editable: true, alert: undefined }] });
});

it("puts a letter after a saved one while the way back from B waits", async () => {
  const page = await start();
  await page.copy(CHAPTER_B);
  page.server.hold(SWITCH);
  page.button(CHAPTER_B).click();
  await held(page, SWITCH);
  page.button(CHAPTER).click();
  await expect.poll(() => page.shown().title).toBe("Chapter A");
  await page.typeAtEnd("?");
  page.server.conflicts.add(CHAPTER);
  page.stopIdle();
  page.server.release(SWITCH);
  await expect.poll(() => [page.server.switches.length, page.idles(), saves(page)]).toEqual([2, 1, 1]);
  await frames(5);
  await page.typeAtEnd("!");
  const typed = page.shown().body;
  page.server.conflicts.delete(CHAPTER);
  page.stopIdle(false);
  page.runIdle();
  await ends(page, "Chapter A", "Base?!");
  expect({ typed, stored: page.server.texts[CHAPTER]!.body, list: list() }).toEqual({ typed: "Base?!", stored: "Base?!", list: [] });
});

it("a letter in A just before the click on B, then A again", async () => {
  const page = await start();
  await page.copy(CHAPTER_B);
  page.server.hold(AUTHOR_EDITS);
  await page.typeAtEnd("x");
  page.button(CHAPTER_B).click();
  await expect.poll(() => page.shown().title).toBe("Chapter B");
  await held(page, AUTHOR_EDITS);
  page.button(CHAPTER).click();
  await expect.poll(() => page.shown().title).toBe("Chapter A");
  await frames(1);
  const from = page.shown().body;
  await page.typeAtEnd("y");
  page.server.release(AUTHOR_EDITS);
  await ends(page, "Chapter A", "Basexy");
  expect({ from, stored: page.server.texts[CHAPTER]!.body }).toEqual({ from: "Basex", stored: "Basexy" });
});

it("keeps the text of the Server and the letters of a click on B with an old copy, and ⌘Z takes only the letters back", async () => {
  const page = await start((server) => { server.undoEdits = true; });
  await page.copy(CHAPTER_B);
  page.server.texts[CHAPTER_B] = { ...page.server.texts[CHAPTER_B]!, revision: "018f0000-0000-7001-8000-000000000807", body: "Beta two" };
  page.server.hold(READ_B);
  page.button(CHAPTER_B).click();
  await expect.poll(() => page.shown().title).toBe("Chapter B");
  await frames(3);
  await page.typeAtEnd("!");
  page.server.release(READ_B);
  await ends(page, "Chapter B", "Beta two!");
  expect(page.server.texts[CHAPTER_B]!.body).toBe("Beta two!");
  // ⌘Z takes only the letter back.
  await undo();
  await expect.poll(() => [page.shown().body, page.saveState(), page.server.texts[CHAPTER_B]!.body]).toEqual(["Beta two", "saved", "Beta two"]);
});

it("the scroll stays at the change of the editor", async () => {
  const page = await start((server) => {
    const blocks = Array.from({ length: 30 }, (_, index) => ({ manuscript_block_id: index === 0 ? BLOCK
      : `018f0000-0000-7001-8000-0000002650${String(index + 10)}`, text: `B${index} ${"江上的雾一直没有散。".repeat(12)}` }));
    server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_B]!, blocks, body: blocks.map(({ text }) => text).join("\n") };
  });
  await page.copy(CHAPTER_B);
  const panel = () => document.querySelector<HTMLElement>(".editor-panel")!;
  page.server.hold(SWITCH);
  await userEvent.click(page.button(CHAPTER_B));
  await expect.poll(() => page.shown().title).toBe("Chapter B");
  await userEvent.click(page.editor().querySelectorAll("p")[3]!, { position: { x: 60, y: 12 } });
  await userEvent.keyboard("新");
  panel().scrollTop = 700;
  await frames(3);
  const arriving = page.editor();
  const tops: number[] = [];
  const stop = new AbortController();
  onTestFinished(() => stop.abort());
  void (async () => { while (!stop.signal.aborted) { tops.push(document.querySelector(".editor-panel")?.scrollTop ?? -1); await frames(1); } })();
  page.server.release(SWITCH);
  await page.opened("Chapter B");
  await expect.poll(page.saveState).toBe("saved");
  await frames(10);
  expect({ tops: [...new Set(tops)], other: page.editor() !== arriving, focus: document.activeElement === page.editor() })
    .toEqual({ tops: [700], other: true, focus: true });
  await userEvent.keyboard("年");
  await expect.poll(() => page.server.texts[CHAPTER_B]!.blocks![3]!.text).toContain("新年");
});

it("the switch to B is refused one time after a letter: B stays, and the open goes again", async () => {
  const page = await start((server) => { server.conflicts.add(CHAPTER_B); });
  await page.copy(CHAPTER_B);
  page.server.hold(SWITCH);
  page.button(CHAPTER_B).click();
  await held(page, SWITCH);
  await page.typeAtEnd("!");
  page.stopIdle();
  page.server.release(SWITCH);
  await expect.poll(() => [page.server.switches.length, page.idles()]).toEqual([1, 1]);
  const during = page.shown();
  page.server.conflicts.delete(CHAPTER_B);
  page.stopIdle(false);
  page.runIdle();
  await ends(page, "Chapter B", "Beta!");
  expect({ during, stored: page.server.texts[CHAPTER_B]!.body }).toEqual({ stored: "Beta!",
    during: { title: "Chapter B", body: "Beta!", editable: true, alert: undefined } });
});

it.each([["Chapter C", CHAPTER_C, [[CHAPTER, CHAPTER_B], [CHAPTER_C, CHAPTER_B]]], ["Chapter B", CHAPTER_B, [[CHAPTER, CHAPTER_B]]]])(
  "opens Chapter B and saves its letter when another browser moved the Project to %s", async (_name, current, switches) => {
    const page = await start();
    await page.copy(CHAPTER_B);
    page.server.moveTo(current);
    page.server.hold(SWITCH);
    page.button(CHAPTER_B).click();
    await held(page, SWITCH);
    await page.typeAtEnd("!");
    page.server.release(SWITCH);
    await ends(page, "Chapter B", "Beta!");
    expect([page.server.switches, page.server.texts[CHAPTER_B]!.body, list()]).toEqual([switches, "Beta!", []]);
  });

it("opens Chapter B again with its letter when the read of the Editor Session fails", async () => {
  const page = await start();
  await page.copy(CHAPTER_B);
  page.server.hold(SWITCH);
  page.button(CHAPTER_B).click();
  await held(page, SWITCH);
  await page.typeAtEnd("!");
  const names = page.server.sessionIds().map((id) => `GET ${P}/editor-sessions/${id}`);
  for (const name of names) page.server.refuse.add(name);
  page.stopIdle();
  const before = page.server.requests.length;
  page.server.release(SWITCH);
  await expect.poll(() => names.some((name) => page.server.requests.slice(before).includes(name))).toBe(true);
  await expect.poll(() => page.idles()).toBe(1);
  const during = page.shown();
  page.server.refuse.clear();
  page.stopIdle(false);
  page.runIdle();
  await ends(page, "Chapter B", "Beta!");
  expect(during).toEqual({ title: "Chapter B", body: "Beta!", editable: true, alert: undefined });
});

it("the title and the text at each frame after a click, and a letter at once", async () => {
  const page = await start();
  await page.copy(CHAPTER_B);
  page.server.hold(SWITCH);
  const look = () => `${page.shown().title}: ${page.shown().body}`;
  const seen: string[] = [];
  page.button(CHAPTER_B).click();
  seen.push(look());
  await Promise.resolve();
  seen.push(look());
  for (let index = 0; index < 6; index += 1) { await new Promise((end) => { requestAnimationFrame(end); }); seen.push(look()); }
  await held(page, SWITCH);
  page.button(CHAPTER).click();
  seen.push(`then ${look()}`);
  for (let index = 0; index < 6; index += 1) { await new Promise((end) => { requestAnimationFrame(end); }); seen.push(look()); }
  page.button(CHAPTER_B).click();
  await page.typeAtEnd("!");
  const typed = look();
  page.server.release(SWITCH);
  await page.opened("Chapter B");
  await expect.poll(page.saveState).toBe("saved");
  expect([seen, typed, look(), page.server.texts[CHAPTER_B]!.body, document.body.innerText.includes("本地恢复")]).toEqual([
    ["Chapter A: Base", ...Array.from({ length: 7 }, () => "Chapter B: Beta"), "then Chapter B: Beta", ...Array.from({ length: 6 }, () => "Chapter A: Base")],
    "Chapter B: !Beta", "Chapter B: !Beta", "!Beta", false]);
});

it.each([
  { text: "stays", stored: "Beta!" },
  { text: "changes before the load", change: "load", stored: "Beta two!" },
  { text: "changes after the load", change: "open", stored: "Beta two!" },
])("a load before the open of B with a letter, and the text of B $text", async ({ change, stored }) => {
  const page = await start();
  await page.copy(CHAPTER_B);
  page.server.hold(READ_B);
  page.button(CHAPTER_B).click();
  await held(page, READ_B);
  await page.typeAtEnd("!");
  await frames(5);
  const changes = () => { page.server.texts[CHAPTER_B] = { ...page.server.texts[CHAPTER_B]!, body: "Beta two", revision: "018f0000-0000-7001-8000-000000000809" }; };
  if (change === "load") changes();
  await page.reload(true);
  page.server.release(READ_B);
  await ends(page, "Chapter A", "Base");
  await frames(20);
  expect([list(), page.server.texts[CHAPTER_B]!.body]).toEqual([[], change === "load" ? "Beta two" : "Beta"]);
  if (change === "open") changes();
  page.button(CHAPTER_B).click();
  await ends(page, "Chapter B", stored);
  expect([list(), page.server.texts[CHAPTER_B]!.body]).toEqual([[], stored]);
});

it.each(["the author", "another browser"])("puts a letter that waits for B into the list when %s deletes B", async (who) => {
  const page = await start((server) => { server.deleteChapter = true; });
  await page.copy(CHAPTER_B);
  page.server.hold(READ_B);
  page.button(CHAPTER_B).click();
  await held(page, READ_B);
  await page.typeAtEnd("!");
  await frames(5);
  await page.reload(true);
  page.server.release(READ_B);
  await ends(page, "Chapter A", "Base");
  expect(list()).toEqual([]);
  if (who === "the author") {
    for (const row of [`[data-chapter-menu="${CHAPTER_B}"]`, '[data-menu-row="delete"]', "[data-confirm-delete-chapter]"]) {
      await expect.poll(() => document.querySelector(row)).not.toBeNull();
      await userEvent.click(document.querySelector(row)!);
    }
  } else {
    page.server.deleteElsewhere(CHAPTER_B);
    await page.reload(true);
  }
  await expect.poll(list).toEqual(["Beta!"]);
  expect(document.body.textContent).toContain("所在章节已被删除");
  await ends(page, "Chapter A", "Base");
});
