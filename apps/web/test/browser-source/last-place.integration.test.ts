import { beforeAll, expect, it, onTestFinished } from "vitest";
import { userEvent } from "vitest/browser";

import { CHAPTER_B, CHAPTER_C, P, READ_B, SWITCH, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, suggest } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { editInOtherTab } from "./other-page-lock.ts";
import updateProjectFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-project.json";
import { BLOCK, CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// docs/design/ui-standards.md, "Manuscript": a Chapter opens at the last place of the author (#2650, #2655, #2658).
useArrivalWorkspace();
beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

type Page = Awaited<ReturnType<typeof openWorkspace>>;
const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
const KEY = `last_places:${OWNER}:${PROJECT}`;
const COUNT = 30;
/** The ID of the paragraph `index`. The first one is the Block of the other tests. */
const blockId = (index: number) => index === 0 ? BLOCK : `018f0000-0000-7001-8000-0000002650${String(index + 10)}`;
const long = (name: string) => {
  const blocks = Array.from({ length: COUNT }, (_, index) => ({ manuscript_block_id: blockId(index),
    text: `${name}${index} ${"江上的雾一直没有散。".repeat(12)}` }));
  return { blocks, body: blocks.map((block) => block.text).join("\n") };
};
const start = (setup: (server: Page["server"]) => void = () => {}) => openWorkspace((server) => {
  Object.assign(server, { acceptEdits: true, sessionBases: true });
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, ...long("A") };
  server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_B]!, ...long("B") };
  setup(server);
});
const panel = () => document.querySelector<HTMLElement>(".editor-panel")!;
const paragraphs = (page: Page) => [...page.editor().querySelectorAll<HTMLElement>(":scope > p")];
/** The first paragraph in view and its distance from the top. */
const view = (page: Page) => {
  const top = panel().getBoundingClientRect().top;
  const first = paragraphs(page).find((item) => item.getBoundingClientRect().bottom > top)!;
  return [first.textContent.split(" ")[0], Math.round(first.getBoundingClientRect().top - top)];
};
/** The word of the paragraph with the caret, and the characters before it. */
const caret = () => {
  const { anchorNode: node, anchorOffset } = getSelection()!;
  const block = (node instanceof Element ? node : node?.parentElement)?.closest("[data-manuscript-editor] > p");
  if (block == null) return undefined;
  const range = document.createRange();
  range.selectNodeContents(block);
  range.setEnd(node!, anchorOffset);
  return [block.textContent.split(" ")[0], range.toString().length];
};
const inText = (page: Page) => document.activeElement === page.editor();
const seen = (page: Page) => ({ view: view(page), caret: caret(), inText: inText(page) });
/** The author goes to the paragraph 12, puts the caret after its 5 characters, and scrolls on. */
async function writesAt(page: Page, scroll = 120) {
  const paragraph = paragraphs(page)[12]!;
  paragraph.scrollIntoView({ block: "start" });
  await userEvent.click(paragraph, { position: { x: 60, y: 12 } });
  await userEvent.keyboard("{Meta>}{ArrowLeft}{/Meta}{ArrowRight>5/}");
  panel().scrollBy(0, scroll);
  await frames(3);
  return seen(page);
}
const row = (page: Page, chapterId: string) => page.button(chapterId);
const opens = async (page: Page, chapterId: string, title: string) => {
  await userEvent.click(row(page, chapterId));
  await page.opened(title);
  await frames(3);
};

it.each(["a reload", "a click on its row", "Enter on its row"])("opens a Chapter at the last place after %s", async (way) => {
  const page = await start();
  const left = await writesAt(page);
  if (way === "a reload") await page.reload();
  else {
    await opens(page, CHAPTER_B, "Chapter B");
    expect([view(page)[0], panel().scrollTop, caret(), inText(page)]).toEqual(["B0", 0, ["B0", 0], true]);
    if (way === "a click on its row") await userEvent.click(row(page, CHAPTER));
    else {
      row(page, CHAPTER).focus();
      await userEvent.keyboard("{Enter>8/}");
    }
  }
  await page.opened("Chapter A");
  await frames(5);
  const back = seen(page);
  await userEvent.keyboard("新");
  await expect.poll(() => page.server.texts[CHAPTER]!.blocks![12]!.text.slice(0, 8)).toBe(`A12 江新上的`);
  expect({ left: left.caret, back, count: page.server.texts[CHAPTER]!.blocks!.length })
    .toEqual({ left: ["A12", 5], back: { ...left, inText: true }, count: COUNT });
});

it("shows the last place at the click, before the Server answers the switch", async () => {
  const page = await start();
  const left = await writesAt(page);
  await opens(page, CHAPTER_B, "Chapter B");
  page.server.hold(SWITCH);
  await userEvent.click(row(page, CHAPTER));
  await expect.poll(() => page.shown().title).toBe("Chapter A");
  await frames(3);
  const early = seen(page);
  panel().scrollBy(0, 300);
  await frames(2);
  const scrolled = seen(page);
  page.server.release(SWITCH);
  await page.opened("Chapter A");
  await frames(3);
  expect([early, seen(page)]).toEqual([{ ...left, inText: true }, scrolled]);
});

const COPIES = {
  "a copy and no open suggestion": { copy: true, takes: true },
  "a copy and an open suggestion": { copy: true, takes: false },
  "no copy": { copy: false, takes: false },
} as const;
it.each((Object.keys(COPIES) as (keyof typeof COPIES)[]).flatMap((kind) => [[kind, "no letter"], [kind, "a letter"]] as const))(
  "goes to the last place of a Chapter with %s, with %s directly after the click", async (kind, letter) => {
    const { copy, takes } = COPIES[kind];
    const page = await start((server) => {
      if (kind === "a copy and an open suggestion") server.lists[CHAPTER_B] = "018f0000-0000-7001-8000-000000000474";
    });
    await opens(page, CHAPTER_B, "Chapter B");
    // The paragraph with the caret is in view, so a letter does not scroll.
    const left = await writesAt(page, -100);
    await opens(page, CHAPTER, "Chapter A");
    // The copies of the page go with a reload.
    if (!copy) await page.reload();
    await page.opened("Chapter A");
    panel().scrollTop = 400;
    await frames(2);
    const earlier = view(page);
    const held = copy ? SWITCH : READ_B;
    page.server.hold(held);
    await userEvent.click(row(page, CHAPTER_B));
    const typed = letter === "a letter";
    if (typed) await userEvent.keyboard("x");
    await frames(3);
    const click = { view: view(page), inText: inText(page) };
    page.server.release(held);
    await page.opened("Chapter B");
    await expect.poll(page.saveState).toBe("saved");
    await frames(5);
    // A caret that takes no letter does not show. A key then ends the jump, so the editor takes no focus at its open.
    expect({ click, open: { view: view(page), inText: inText(page) }, text: page.server.texts[CHAPTER_B]!.blocks![12]!.text.slice(0, 6) })
      .toEqual({ click: { view: copy ? left.view : earlier, inText: takes }, open: { view: left.view, inText: takes || !typed },
        text: takes && typed ? "B12 江x" : "B12 江上" });
    if (!typed) expect(caret()).toEqual(left.caret);
  });

it("opens at the scroll place with the caret at the start when the author only scrolled", async () => {
  const page = await start();
  panel().scrollTop = 1500;
  await frames(2);
  const left = view(page);
  await page.reload();
  await page.opened("Chapter A");
  await frames(5);
  expect([left[0] !== "A0", seen(page)]).toEqual([true, { view: left, caret: ["A0", 0], inText: true }]);
});

it.each([
  ["shorter", (blocks: { manuscript_block_id: string; text: string }[]) => blocks.map((block, index) => index === 12 ? { ...block, text: "A12" } : block),
    ["A12", 3]],
  ["gone", (blocks: { manuscript_block_id: string; text: string }[]) => blocks.filter((_, index) => index !== 12), ["A0", 0]],
])("puts the caret into the text when its paragraph is %s", async (_, change, place) => {
  const page = await start();
  await writesAt(page, 700);
  const left = view(page);
  await page.reload(false, { between: async () => {
    const text = page.server.texts[CHAPTER]!;
    const blocks = change(text.blocks! as { manuscript_block_id: string; text: string }[]);
    page.server.texts[CHAPTER] = { ...text, revision: "018f0000-0000-7001-8000-000000265090", blocks, body: blocks.map((block) => block.text).join("\n") };
  } });
  await page.opened("Chapter A");
  await frames(5);
  expect(seen(page)).toEqual({ view: left, caret: place, inText: true });
});

it("puts the caret at the end of the paragraph whose candidate had it", async () => {
  const page = await start((server) => {
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks: long("A").blocks.slice(0, 2), body: long("A").blocks.slice(0, 2).map((block) => block.text).join("\n") };
    suggest(server, { ...ONE, operations: [{ ...FIRST_PART, manuscript_block_id: blockId(1) }] });
  });
  await expect.poll(() => document.querySelector(".block-proposal-text")).not.toBeNull();
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await page.reload();
  await page.opened("Chapter A");
  await expect.poll(() => document.querySelector(".block-proposal-text")).not.toBeNull();
  expect([caret(), inText(page)]).toEqual([["A1", long("A").blocks[1]!.text.length], true]);
});

it("keeps the focus in the message field when the author writes there during the open", async () => {
  const page = await start((server) => { server.assistance = true; });
  const left = await writesAt(page);
  await opens(page, CHAPTER_B, "Chapter B");
  page.server.hold(SWITCH);
  await userEvent.click(row(page, CHAPTER));
  const field = document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
  await userEvent.click(field);
  await userEvent.keyboard("问");
  page.server.release(SWITCH);
  await page.opened("Chapter A");
  await frames(5);
  await userEvent.keyboard("题");
  expect([view(page), document.activeElement === field, field.value]).toEqual([left.view, true, "问题"]);
});

it("opens at the start with no error when the browser refuses its storage", async () => {
  const page = await start();
  await writesAt(page);
  const { getItem, setItem } = Storage.prototype;
  const refuses = (key: string) => { if (key === KEY) throw new DOMException("The storage is refused.", "SecurityError"); };
  Storage.prototype.getItem = function (key) { refuses(key); return getItem.call(this, key); };
  Storage.prototype.setItem = function (key, value) { refuses(key); setItem.call(this, key, value); };
  onTestFinished(() => { Object.assign(Storage.prototype, { getItem, setItem }); });
  await opens(page, CHAPTER_B, "Chapter B");
  await opens(page, CHAPTER, "Chapter A");
  expect([view(page)[0], panel().scrollTop, caret(), inText(page)]).toEqual(["A0", 0, ["A0", 0], true]);
});

it("takes the scroll place only in a tab that does not edit, and keeps no place of that tab", async () => {
  const page = await start();
  const left = await writesAt(page);
  let closes = () => {};
  await page.reload(false, { between: async () => { closes = await editInOtherTab(PROJECT); } });
  await expect.poll(() => document.querySelector("[data-read-only-line]")).not.toBeNull();
  await frames(5);
  const kept = localStorage.getItem(KEY);
  const reader = { view: view(page), inText: inText(page) };
  panel().scrollTop = 0;
  await frames(2);
  window.dispatchEvent(new Event("pagehide"));
  const after = localStorage.getItem(KEY);
  closes();
  expect({ reader, same: after === kept }).toEqual({ reader: { view: left.view, inText: false }, same: true });
});

it("keeps the place when the page goes away or to the back, for the Chapters of the tree only", async () => {
  const page = await start();
  const stored = () => JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, { caret: unknown }>;
  localStorage.setItem(KEY, JSON.stringify({ "018f0000-0000-7001-8000-000000265099": { caret: { owner: BLOCK, offset: 1 } } }));
  await writesAt(page);
  window.dispatchEvent(new Event("pagehide"));
  const gone = stored();
  await userEvent.keyboard("{ArrowRight}");
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
  onTestFinished(() => { Reflect.deleteProperty(document, "visibilityState"); });
  document.dispatchEvent(new Event("visibilitychange"));
  Reflect.deleteProperty(document, "visibilityState");
  expect([Object.keys(gone), gone[CHAPTER]?.caret, stored()[CHAPTER]?.caret])
    .toEqual([[CHAPTER], { owner: blockId(12), offset: 5 }, { owner: blockId(12), offset: 6 }]);
});

const FIELDS = {
  "the Project": ["[data-begin-rename-project]", 'input[name="rename-title"]'],
  "a Volume": ["[data-begin-rename-volume]", 'input[name="volume-title"]'],
  "a Chapter": ["[data-begin-rename-chapter]", 'input[name="chapter-title"]'],
} as const;
it.each((Object.keys(FIELDS) as (keyof typeof FIELDS)[]).flatMap((item) =>
  (["Enter", "Escape", "a click elsewhere"] as const).map((end) => [item, end] as const)))(
  "gives the focus after the rename of %s with %s", async (item, end) => {
    const page = await start((server) => {
      server.routes.set(`PATCH ${P}`, () => jsonResponse({ ...updateProjectFixture, project_scope: SCOPE,
        receipt: { ...updateProjectFixture.receipt, project_scope: SCOPE } }));
    });
    const left = await writesAt(page);
    const menu = item === "the Project" ? ".project-heading [data-project-menu]" : item === "a Volume" ? "[data-create-chapter-menu]" : `li[data-chapter-id="${CHAPTER_C}"] [data-chapter-menu]`;
    await userEvent.click(document.querySelector(menu)!, { force: true });
    await userEvent.click(document.querySelector(FIELDS[item][0])!);
    await expect.poll(() => document.activeElement === document.querySelector(FIELDS[item][1])).toBe(true);
    if (end === "a click elsewhere") await userEvent.click(document.querySelector(".tree-footer")!, { position: { x: 1, y: 1 } });
    else await userEvent.keyboard(`{${end}}`);
    await expect.poll(() => document.querySelector(FIELDS[item][1])).toBeNull();
    await frames(3);
    expect(end === "a click elsewhere" ? { view: view(page), inText: inText(page) } : seen(page))
      .toEqual(end === "a click elsewhere" ? { view: left.view, inText: false } : left);
  });
