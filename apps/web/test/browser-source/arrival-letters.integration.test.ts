import { beforeAll, expect, it, onTestFinished } from "vitest";
import { userEvent } from "vitest/browser";

import { AUTHOR_EDITS, CHAPTER_B, READ_B, SWITCH, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { frames } from "./frames.ts";
import { BLOCK, CHAPTER } from "./scenario.ts";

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
const saves = (page: Page) => page.server.requests.filter((name) => name === AUTHOR_EDITS).length;
const held = (page: Page, name: string) => expect.poll(() => page.server.isHeld(name)).toBe(true);
const ends = (page: Page, title: string, body: string) => expect.poll(() => ({ ...page.ready(), save: page.saveState() }),
  { timeout: 8_000 }).toEqual({ title, body, editable: true, alert: undefined, save: "saved" });

it("row 8, no command yet: B, then A with letters", async () => {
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

it("row 8, the command is on its way: B, then A with letters", async () => {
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

it("row 8, the way back to A fails one time after B is the Current Chapter", async () => {
  const page = await start();
  await page.copy(CHAPTER_B);
  page.server.hold(SWITCH);
  page.button(CHAPTER_B).click();
  await held(page, SWITCH);
  page.button(CHAPTER).click();
  await expect.poll(() => page.shown().title).toBe("Chapter A");
  await page.typeAtEnd("?");
  page.server.conflicts.add(CHAPTER);
  page.server.release(SWITCH);
  await expect.poll(() => page.server.switches.length).toBe(2);
  await frames(60);
  const during = { ...page.shown(), saves: saves(page) };
  page.server.conflicts.delete(CHAPTER);
  await ends(page, "Chapter A", "Base?");
  expect({ during, stored: page.server.texts[CHAPTER]!.body }).toEqual({ stored: "Base?",
    during: { title: "Chapter A", body: "Base?", editable: true, alert: undefined, saves: 1 } });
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

it("the letters of a click on B, with an old copy: they win", async () => {
  const page = await start();
  await page.copy(CHAPTER_B);
  page.server.texts[CHAPTER_B] = { ...page.server.texts[CHAPTER_B]!, revision: "018f0000-0000-7001-8000-000000000807", body: "Beta two" };
  page.server.hold(READ_B);
  page.button(CHAPTER_B).click();
  await expect.poll(() => page.shown().title).toBe("Chapter B");
  await frames(3);
  await page.typeAtEnd("!");
  page.server.release(READ_B);
  await ends(page, "Chapter B", "Beta!");
  expect(page.server.texts[CHAPTER_B]!.body).toBe("Beta!");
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
  page.server.release(SWITCH);
  await expect.poll(() => page.server.switches.length).toBe(1);
  await frames(30);
  const during = page.shown();
  page.server.conflicts.delete(CHAPTER_B);
  await ends(page, "Chapter B", "Beta!");
  expect({ during, stored: page.server.texts[CHAPTER_B]!.body }).toEqual({ stored: "Beta!",
    during: { title: "Chapter B", body: "Beta!", editable: true, alert: undefined } });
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

const list = () => [...document.querySelectorAll("[data-local-recovery-text]")].map((item) => item.textContent.trim());
it.each([
  { text: "is the one from before the letter", server: "Beta", stored: "Beta!", rows: [] },
  { text: "changed since then", server: "Beta two", stored: "Beta two", rows: ["Beta!"] },
])("a load before the open of B with a letter, and the text of B $text", async ({ server, stored, rows }) => {
  const page = await start();
  await page.copy(CHAPTER_B);
  page.server.hold(READ_B);
  page.button(CHAPTER_B).click();
  await held(page, READ_B);
  await page.typeAtEnd("!");
  await frames(5);
  await page.reload(true);
  page.server.release(READ_B);
  await ends(page, "Chapter A", "Base");
  await frames(20);
  const atLoad = { list: list(), stored: page.server.texts[CHAPTER_B]!.body };
  if (server !== "Beta") page.server.texts[CHAPTER_B] = { ...page.server.texts[CHAPTER_B]!, body: server, revision: "018f0000-0000-7001-8000-000000000809" };
  page.button(CHAPTER_B).click();
  await ends(page, "Chapter B", stored);
  await expect.poll(list).toEqual(rows);
  expect({ atLoad, stored: page.server.texts[CHAPTER_B]!.body }).toEqual({ atLoad: { list: [], stored: "Beta" }, stored });
});
