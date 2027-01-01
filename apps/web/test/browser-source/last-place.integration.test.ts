import { beforeAll, expect, it, onTestFinished } from "vitest";
import { userEvent } from "vitest/browser";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import { CHAPTER_B, CHAPTER_C, JUMP, P, PROPOSAL, READ_B, READ_C, LOCATION, RUN, SWITCH, VOLUME, openProposals, openWorkspace,
  refusedSave, searchMatch, seedRun, suggestFromRun, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, click, suggest } from "./decision-page.ts";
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

it.each(["a reload", "a click on its row", "Enter on its row", "a link of the address"])("opens a Chapter at the last place after %s", async (way) => {
  const page = await start();
  const left = await writesAt(page);
  if (way === "a reload") await page.reload();
  else if (way === "a link of the address") {
    await opens(page, CHAPTER_B, "Chapter B");
    history.replaceState(null, "", `?chapter=${CHAPTER}`);
    await page.reload();
  } else {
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

it("keeps the last place of the next Chapter, which the page did not open, through the delete of the open one", async () => {
  const page = await start((server) => { server.deleteChapter = true; });
  await opens(page, CHAPTER_B, "Chapter B");
  const left = await writesAt(page);
  await opens(page, CHAPTER, "Chapter A");
  // The copies of the page go with a reload.
  await page.reload();
  await page.opened("Chapter A");
  const place = () => (JSON.parse(localStorage.getItem(KEY)!) as Record<string, unknown>)[CHAPTER_B];
  const kept = place();
  const remove = `DELETE ${P}/chapters/${CHAPTER}`;
  for (const name of [READ_B, remove]) page.server.hold(name);
  for (const control of ["chapter-menu", "delete-chapter", "confirm-delete-chapter"]) await click(`[data-${control}="${CHAPTER}"]`);
  await expect.poll(() => page.server.isHeld(READ_B)).toBe(true);
  expect(page.shown().title).toBe("Chapter B");
  // The author clicks into the text, which is not there yet.
  await userEvent.click(page.editor(), { position: { x: 60, y: 5 }, force: true });
  expect(inText(page)).toBe(true);
  page.server.release(READ_B);
  await expect.poll(() => paragraphs(page).length).toBe(COUNT);
  await frames(3);
  expect([view(page), place()]).toEqual([left.view, kept]);
  page.server.release(remove);
  await page.opened("Chapter B");
  await frames(3);
  expect([view(page), place()]).toEqual([left.view, kept]);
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
  await page.reload();
  await page.opened("Chapter A");
  await frames(5);
  expect([view(page)[0], panel().scrollTop, caret(), inText(page)]).toEqual(["A0", 0, ["A0", 0], true]);
  // The page itself has the place until its end.
  const left = await writesAt(page);
  await opens(page, CHAPTER_B, "Chapter B");
  await opens(page, CHAPTER, "Chapter A");
  expect(seen(page)).toEqual(left);
});

it.each(["null", "[]", "7", "{", JSON.stringify({ [CHAPTER]: { caret: { owner: 1 }, view: { blockId: BLOCK, top: "1" } } }), JSON.stringify({ [CHAPTER]: 3 })])(
  "opens at the start when the stored value is %s", async (value) => {
    const page = await start();
    await page.reload(false, { between: async () => { localStorage.setItem(KEY, value); } });
    await page.opened("Chapter A");
    await frames(5);
    expect([view(page)[0], panel().scrollTop, caret(), inText(page)]).toEqual(["A0", 0, ["A0", 0], true]);
  });

it("keeps the view and the stored caret when a tab that only read takes the edit", async () => {
  const page = await start();
  const left = await writesAt(page);
  let closes = () => {};
  await page.reload(false, { between: async () => { closes = await editInOtherTab(PROJECT); } });
  await expect.poll(() => document.querySelector("[data-edit-here]:not(:disabled)")).not.toBeNull();
  await userEvent.click(paragraphs(page).at(-3)!);
  panel().scrollTop = 900;
  await frames(3);
  const reads = view(page);
  // The button is above the title, so the pointer would move the view first.
  document.querySelector<HTMLElement>("[data-edit-here]")!.focus({ preventScroll: true });
  await userEvent.keyboard("{Enter}");
  closes();
  await expect.poll(() => document.querySelector("[data-read-only-line]")).toBeNull();
  await page.opened("Chapter A");
  await frames(5);
  const now = seen(page);
  await userEvent.keyboard("新");
  await expect.poll(() => page.server.texts[CHAPTER]!.blocks![12]!.text.slice(0, 8)).toBe("A12 江新上的");
  expect(now).toEqual({ view: reads, caret: left.caret, inText: true });
});

const targetShows = (page: Page) => {
  const [target, box] = [paragraphs(page)[20]!.getBoundingClientRect(), panel().getBoundingClientRect()];
  return target.bottom > box.top && target.top < box.bottom;
};
it("goes to a search match in another Chapter, and not to the last place", async () => {
  const page = await start((server) => { server.search = [searchMatch(CHAPTER, blockId(20), 4, 6)]; });
  await writesAt(page);
  await opens(page, CHAPTER_B, "Chapter B");
  await click("[data-search-toggle]");
  await userEvent.keyboard("江上");
  await click("[data-search-each]");
  await click("[data-search-match]");
  await page.opened("Chapter A");
  await frames(5);
  expect([caret(), getSelection()!.toString().length, inText(page), targetShows(page)]).toEqual([["A20", 4], 2, true, true]);
});

// The candidate shows from the copy at the press. The Chapter opens, and the reads of its open suggestions wait.
it.each(["no key", "a key"])("goes to no last place before the candidate of a pressed row in another Chapter, with %s during the wait", async (key) => {
  const [READ, LIST] = [`GET ${P}/proposals/${PROPOSAL}`, openProposals(CHAPTER)];
  const page = await start((server) => {
    suggest(server, { ...ONE, operations: [{ ...FIRST_PART, manuscript_block_id: blockId(20) }],
      source: { kind: "agent_run_decision", run_id: RUN, decision_id: "018f0000-0000-7001-8000-000000000473" } });
    seedRun(server, CHAPTER, [{ ...LOCATION, chapter_id: CHAPTER, manuscript_block_id: blockId(20),
      outcome: { ...LOCATION.outcome, operation_id: FIRST_PART.operation_id } }]);
  });
  await expect.poll(() => document.querySelector(".block-proposal-text")).not.toBeNull();
  await writesAt(page);
  await opens(page, CHAPTER_B, "Chapter B");
  page.server.hold(SWITCH);
  await click("[data-proposal-location]");
  await expect.poll(() => page.server.isHeld(SWITCH)).toBe(true);
  for (const held of [READ, LIST]) page.server.hold(held);
  page.server.release(SWITCH);
  await expect.poll(() => [page.shown().title, page.shown().editable, page.server.isHeld(READ)]).toEqual(["Chapter A", true, true]);
  await frames(5);
  const early = [document.querySelector(".block-proposal-text") !== null, inText(page), targetShows(page)];
  if (key === "a key") await userEvent.keyboard("x");
  for (const held of [READ, LIST]) page.server.release(held);
  await expect.poll(() => document.querySelector(".block-proposal-text")).not.toBeNull();
  await frames(10);
  expect({ early, inText: inText(page), candidate: document.querySelector(".block-proposal-text")?.textContent, shows: targetShows(page), sent: page.server.editRequests.length })
    // The caret is in the candidate from the open.
    .toEqual({ early: [true, true, true], inText: true, candidate: key === "a key" ? "xFirst new." : "First new.", shows: true, sent: 0 });
});

it.each(["", " during a drag in the tree"])("leaves the view of a new Chapter at its open%s when the author typed more than one screen", async (drag) => {
  const page = await start((server) => { Object.assign(server, { deleteChapter: true, undoEdits: true }); });
  const CREATE = `POST ${P}/volumes/${VOLUME}/chapters`;
  page.server.hold(CREATE);
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await expect.poll(() => document.querySelector("form[data-create-chapter] input")).not.toBeNull();
  await userEvent.keyboard("New{Enter}");
  await expect.poll(() => page.shown().title).toBe("New");
  await userEvent.keyboard("行{Enter}".repeat(40));
  await frames(3);
  const before = panel().scrollTop;
  if (drag !== "") {
    await applyTrustedInput({ operation: "pointer_down", selector: `button[data-chapter-title][data-chapter-id="${CHAPTER_C}"]` });
    onTestFinished(async () => { await applyTrustedInput({ operation: "pointer_up" }); });
    const { left, top } = row(page, CHAPTER_B).getBoundingClientRect();
    await applyTrustedInput({ operation: "pointer_move", selector: "nav", x: left + 20, y: top + 4 });
  }
  page.server.release(CREATE);
  await page.opened("New");
  await expect.poll(page.saveState, { timeout: 5_000 }).toBe("saved");
  await frames(5);
  if (drag !== "") {
    expect([panel().scrollTop, document.querySelector(".chapter-drag-card")?.textContent]).toEqual([before, "第3章 Chapter C"]);
    await userEvent.keyboard("{Escape}");
  }
  expect([before > 300, panel().scrollTop, inText(page)]).toEqual([true, before, true]);
});

it("keeps the paragraph of the caret when the Chapter opens with one more paragraph before it", async () => {
  // The Editor Session of Chapter B gets the later text as its base.
  const page = await start((server) => { server.sessionBases = false; });
  await opens(page, CHAPTER_B, "Chapter B");
  const left = await writesAt(page, -100);
  await opens(page, CHAPTER, "Chapter A");
  page.server.hold(READ_B);
  await userEvent.click(row(page, CHAPTER_B));
  await expect.poll(() => [page.shown().title, inText(page)]).toEqual(["Chapter B", true]);
  await expect.poll(() => page.server.isHeld(READ_B)).toBe(true);
  page.server.editElsewhere(CHAPTER_B);
  const text = page.server.texts[CHAPTER_B]!;
  const blocks = [{ manuscript_block_id: blockId(80), text: "New first." }, ...text.blocks! as { manuscript_block_id: string; text: string }[]];
  page.server.texts[CHAPTER_B] = { ...text, blocks, body: blocks.map((block) => block.text).join("\n") };
  page.server.release(READ_B);
  await expect.poll(() => paragraphs(page).length).toBe(COUNT + 1);
  await page.opened("Chapter B");
  await frames(3);
  const { view: [first, top], ...back } = seen(page);
  await userEvent.keyboard("新");
  await expect.poll(() => page.server.texts[CHAPTER_B]!.blocks![13]!.text.slice(0, 8)).toBe("B12 江新上的");
  // The place of the view is a whole number of pixels.
  expect({ first, near: Math.abs(Number(top) - Number(left.view[1])) <= 1, ...back })
    .toEqual({ first: left.view[0], near: true, caret: left.caret, inText: true });
});

it("keeps the last paragraph as the view when only a long candidate after it is in view", async () => {
  const page = await start((server) => {
    const blocks = long("A").blocks.slice(0, 2);
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: blocks.map((block) => block.text).join("\n") };
    suggest(server, { ...ONE, operations: [{ ...FIRST_PART, manuscript_block_id: blockId(1), candidate_text: "雾散了。".repeat(900) }] });
  });
  await expect.poll(() => document.querySelector(".block-proposal-text")).not.toBeNull();
  panel().scrollTop = 1500;
  await frames(2);
  const above = paragraphs(page).every((item) => item.getBoundingClientRect().bottom < panel().getBoundingClientRect().top);
  window.dispatchEvent(new Event("pagehide"));
  const stored = JSON.parse(localStorage.getItem(KEY)!) as Record<string, { view?: { blockId: string } }>;
  expect([above, stored[CHAPTER]?.view?.blockId]).toEqual([true, blockId(1)]);
});

it.each(["Enter", "Space"])("gives the text the focus after 拒绝 with %s of a change whose paragraph is gone", async (key) => {
  const page = await start((server) => {
    suggest(server, { ...ONE, operations: [{ ...FIRST_PART, manuscript_block_id: blockId(70) }] });
  });
  const button = () => document.querySelector<HTMLButtonElement>(".block-proposal-unavailable [data-proposal-reject]");
  await expect.poll(button).not.toBeNull();
  const left = await writesAt(page);
  button()!.focus({ preventScroll: true });
  await userEvent.keyboard(key === "Enter" ? "{Enter>6/}" : " ");
  await expect.poll(button).toBeNull();
  await frames(3);
  expect({ ...seen(page), count: paragraphs(page).length }).toEqual({ ...left, count: COUNT });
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
    .toEqual([[CHAPTER], { owner: blockId(12), offset: 5, placed: true }, { owner: blockId(12), offset: 6, placed: true }]);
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

it.each(["the Project", "a Volume"] as const)("keeps the title field of %s with its focus and its selection when Enter does not close it", async (item) => {
  const page = await start((server) => {
    server.undoEdits = true;
    server.routes.set(`PATCH ${P}`, () => jsonResponse({ ...updateProjectFixture, project_scope: SCOPE,
      receipt: { ...updateProjectFixture.receipt, project_scope: SCOPE } }));
  });
  await writesAt(page);
  await userEvent.click(document.querySelector(item === "the Project" ? ".project-heading [data-project-menu]" : "[data-create-chapter-menu]")!, { force: true });
  await userEvent.click(document.querySelector(FIELDS[item][0])!);
  const field = () => document.querySelector<HTMLInputElement>(FIELDS[item][1]);
  await expect.poll(() => document.activeElement === field()).toBe(true);
  await userEvent.keyboard("   {Enter}");
  await frames(3);
  const open = document.activeElement === field();
  // The author leaves the field, comes back into it, and leaves it with the pointer after a real title.
  await userEvent.keyboard("新的题目");
  field()!.setSelectionRange(2, 2);
  field()!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  const selection = [field()!.selectionStart, field()!.selectionEnd];
  await userEvent.click(document.querySelector(".tree-footer")!, { position: { x: 1, y: 1 } });
  await frames(3);
  expect({ open, selection, inText: inText(page) }).toEqual({ open: true, selection: [2, 2], inText: false });
});

it("ends the sentence of a jump that failed at a click on the open Chapter, which reads nothing and moves no scroll", async () => {
  const page = await start((server) => { suggestFromRun(server); server.refuse.add(READ_C); });
  const left = await writesAt(page);
  await click(JUMP);
  await expect.poll(() => page.shown().alert).toBe("无法打开这一章：快照已过期。");
  await expect.poll(() => page.shown().editable).toBe(true);
  await frames(3);
  const requests = page.server.requests.length;
  await userEvent.click(row(page, CHAPTER));
  await expect.poll(() => page.shown().alert).toBeUndefined();
  await frames(10);
  expect([view(page), page.server.requests.slice(requests), page.server.switches]).toEqual([left.view, [], []]);
});

it("keeps 需要处理 and its reason at a click on the open Chapter", async () => {
  const page = await start((server) => { server.saveAnswer = refusedSave; });
  await writesAt(page);
  await userEvent.keyboard("x");
  await expect.poll(() => page.footer()).toBe("需要处理");
  const failure = () => document.querySelector("[data-editor-failure]")?.getAttribute("data-editor-failure");
  const shown = [page.footer(), failure(), page.shown()];
  expect(failure()).toBeDefined();
  await userEvent.click(row(page, CHAPTER));
  await frames(10);
  expect([page.footer(), failure(), page.shown()]).toEqual(shown);
});
