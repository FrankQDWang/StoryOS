import { beforeEach, expect, it, onTestFinished } from "vitest";
import { userEvent } from "vitest/browser";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd, manuscriptBody } from "../support/manuscript-surface.ts";
import { BLOCK, CHAPTER, REVISION } from "./scenario.ts";
import {
  CHAPTER_B, CHAPTER_C, READ_B, READ_C, CHALLENGE, SWITCH, SESSION_READ, AUTHOR_EDITS, type Text, searchMatch,
  useArrivalWorkspace,
  journalFaults, openWorkspace, openProposals, RETURN_C, seedRun,
} from "./chapter-arrival-harness.ts";
import { searchManuscriptFor } from "../support/manuscript-search.ts";
import "../support/short-poll.ts";

useArrivalWorkspace();
// An earlier test can leave the page scrolled, so each test starts at the top of the page.
beforeEach(() => { scrollTo(0, 0); });

// A Chapter whose second Block is below a first Block that is higher than the screen (#2092).
const FILLER = "长".repeat(6000);
const BLOCK_2 = "018f0000-0000-7001-8000-000000209201";
const twoBlocks = (revision: string, title: string, second: string): Text => ({ revision, title,
  body: `${FILLER}\n${second}`,
  blocks: [{ manuscript_block_id: BLOCK, text: FILLER }, { manuscript_block_id: BLOCK_2, text: second }] });

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;

/** Searches the manuscript for `query`, and gives the element of each result. */
async function searchFor(workspace: Workspace, query: string) {
  await searchManuscriptFor(workspace.root, query);
  await expect.poll(() => workspace.root.querySelectorAll("[data-search-match]").length)
    .toBe(workspace.server.search.length);
  return [...workspace.root.querySelectorAll<HTMLElement>("[data-search-match]")];
}

/**
 * The result of the match in `chapterId`. When the matches of `query` do not show, the author searches for it first.
 * The open Chapter is the first group, so a test finds a result by its Chapter.
 */
async function resultIn(workspace: Workspace, chapterId: string, query = "星辰") {
  const shown = workspace.root.querySelector("[data-search-outcome]")?.getAttribute("data-search-query") === query;
  const rows = shown ? [...workspace.root.querySelectorAll<HTMLElement>("[data-search-match]")]
    : await searchFor(workspace, query);
  return rows.find((row) => row.dataset.chapterId === chapterId)!;
}

/** The author gives the tree back with the cross before an action in the tree. */
async function backToTree(workspace: Workspace) {
  workspace.root.querySelector<HTMLElement>("[data-search-close]")!.click();
  await expect.poll(() => workspace.root.querySelector('nav[aria-label="稿件目录"]')?.hasAttribute("hidden"))
    .toBe(false);
}

/** The selection: the index of the Block of the editor that has it, its range in that Block, and its text. */
function selected(editor: HTMLElement) {
  const selection = getSelection()!;
  const block = [...editor.querySelectorAll(":scope > p")].findIndex((paragraph) =>
    paragraph.contains(selection.anchorNode));
  return { block, from: selection.anchorOffset, to: selection.focusOffset, text: selection.toString() };
}

const inView = (target: Element | Range) => {
  const rect = target.getBoundingClientRect();
  // A scroll to the bottom edge can leave a part of a pixel below it.
  return Math.round(rect.top) >= 0 && Math.round(rect.bottom) <= innerHeight;
};

it("shows the Chapter title and the text around the match in each search result, with no character range",
  async () => {
    const workspace = await openWorkspace((server) => {
      server.search = [
        searchMatch(CHAPTER, BLOCK, 21, 23, { before_text: "前文", before_truncated: true, after_text: "后文" }),
        searchMatch(CHAPTER_B, BLOCK, 0, 2, { after_text: "其后", after_truncated: true }),
        searchMatch(CHAPTER_C, BLOCK, 3, 5, { before_text: "开头" }),
      ];
    });
    const rows = await searchFor(workspace, "星辰");
    // The title at hover shows a cut Chapter title in full.
    const chapter = (row: HTMLElement) => row.closest("[role=group]")?.querySelector<HTMLElement>("[data-search-chapter]");
    expect(rows.map((row) => ({ title: chapter(row)?.textContent?.trim(), hover: chapter(row)?.title,
      line: row.querySelector("[data-search-text]")?.textContent, marked: row.querySelector("mark")?.textContent,
      range: row.textContent.includes("第") }))).toEqual([
      { title: "Chapter A", hover: "Chapter A", line: "…前文星辰后文", marked: "星辰", range: false },
      { title: "Chapter B", hover: "Chapter B", line: "星辰其后…", marked: "星辰", range: false },
      { title: "Chapter C", hover: "Chapter C", line: "开头星辰", marked: "星辰", range: false },
    ]);
  });

it("selects the match of a result of the shown Chapter and moves it into view, with no change of the text",
  async () => {
    const workspace = await openWorkspace((server) => {
      server.texts[CHAPTER] = twoBlocks(REVISION, "Chapter A", "开头星辰结尾");
      server.search = [searchMatch(CHAPTER, BLOCK_2, 2, 4)];
    });
    const [row] = await searchFor(workspace, "星辰");
    const target = () => workspace.editor().querySelectorAll(":scope > p")[1]!;
    expect(inView(target())).toBe(false);
    const before = workspace.server.requests.length;

    row!.click();

    await expect.poll(() => selected(workspace.editor())).toEqual({ block: 1, from: 2, to: 4, text: "星辰" });
    expect({ inView: inView(getSelection()!.getRangeAt(0)), body: manuscriptBody(workspace.editor()),
      save: workspace.saveState(), requests: workspace.server.requests.slice(before) })
      .toEqual({ inView: true, body: `${FILLER}\n开头星辰结尾`, save: "saved", requests: [] });
  });

it("opens the Chapter of a result, and then selects the match of the latest result in it", async () => {
  const workspace = await openWorkspace((server) => {
    server.texts[CHAPTER_B] = twoBlocks(server.texts[CHAPTER_B]!.revision, "Chapter B", "星辰甲星辰乙");
    server.search = [searchMatch(CHAPTER_B, BLOCK_2, 0, 2), searchMatch(CHAPTER_B, BLOCK_2, 3, 5)];
  });
  const [first, second] = await searchFor(workspace, "星辰");
  workspace.server.hold(READ_B);

  first!.click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  second!.click();
  expect({ title: workspace.shown().title, text: selected(workspace.editor()).text })
    .toEqual({ title: "Chapter A", text: "" });
  workspace.server.release(READ_B);

  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  await expect.poll(() => selected(workspace.editor())).toEqual({ block: 1, from: 3, to: 5, text: "星辰" });
  expect({ inView: inView(getSelection()!.getRangeAt(0)), body: manuscriptBody(workspace.editor()),
    edits: workspace.server.requests.filter((name) => name === AUTHOR_EDITS) })
    .toEqual({ inView: true, body: `${FILLER}\n星辰甲星辰乙`, edits: [] });
});

it("moves a Block whose text changed after the search into view and selects nothing", async () => {
  const workspace = await openWorkspace((server) => {
    server.texts[CHAPTER] = twoBlocks(REVISION, "Chapter A", "开头星辰结尾");
    server.search = [searchMatch(CHAPTER, BLOCK_2, 0, 2)];
  });
  const [row] = await searchFor(workspace, "星辰");
  const target = () => workspace.editor().querySelectorAll(":scope > p")[1]!;
  expect(inView(target())).toBe(false);
  const before = workspace.server.requests.length;

  row!.click();

  await expect.poll(() => inView(target())).toBe(true);
  expect({ text: selected(workspace.editor()).text, body: manuscriptBody(workspace.editor()),
    requests: workspace.server.requests.slice(before) })
    .toEqual({ text: "", body: `${FILLER}\n开头星辰结尾`, requests: [] });
});

it("removes an earlier selection when the Block text of a later result changed after the search", async () => {
  const workspace = await openWorkspace((server) => {
    server.texts[CHAPTER] = twoBlocks(REVISION, "Chapter A", "开头星辰结尾");
    server.search = [searchMatch(CHAPTER, BLOCK_2, 2, 4), searchMatch(CHAPTER, BLOCK_2, 0, 2)];
  });
  const [current, changed] = await searchFor(workspace, "星辰");
  current!.click();
  await expect.poll(() => selected(workspace.editor()).text).toBe("星辰");

  changed!.click();

  await expect.poll(() => selected(workspace.editor()).text).toBe("");
  expect({ inView: inView(workspace.editor().querySelectorAll(":scope > p")[1]!),
    body: manuscriptBody(workspace.editor()) }).toEqual({ inView: true, body: `${FILLER}\n开头星辰结尾` });
});

it("only opens the Chapter of a result whose Block the Chapter no longer has", async () => {
  const workspace = await openWorkspace((server) => {
    server.search = [searchMatch(CHAPTER_B, BLOCK_2, 0, 4)];
  });
  const [row] = await searchFor(workspace, "Beta");

  row!.click();

  await expect.poll(workspace.ready).toEqual({ title: "Chapter B", body: "Beta", editable: true, alert: undefined });
  expect({ text: selected(workspace.editor()).text,
    edits: workspace.server.requests.filter((name) => name === AUTHOR_EDITS) }).toEqual({ text: "", edits: [] });
});

it("does not select a match again when the editor of its Chapter starts again after a switch that failed", async () => {
  const workspace = await openWorkspace((server) => {
    server.texts[CHAPTER] = twoBlocks(REVISION, "Chapter A", "开头星辰结尾");
    server.search = [searchMatch(CHAPTER, BLOCK_2, 2, 4)];
  });
  const [row] = await searchFor(workspace, "星辰");
  row!.click();
  await expect.poll(() => selected(workspace.editor()).text).toBe("星辰");
  await backToTree(workspace);
  await workspace.copy(CHAPTER_B);
  workspace.server.refuse.add(READ_B);
  const arriving = workspace.editor();
  focusManuscriptEnd(arriving, window);

  workspace.button(CHAPTER_B).click();

  await expect.poll(() => ({ title: workspace.shown().title, alert: workspace.shown().alert }))
    .toEqual({ title: "Chapter A", alert: "无法打开这一章：快照已过期。" });
  expect({ started: workspace.editor() !== arriving, text: selected(workspace.editor()).text })
    .toEqual({ started: true, text: "" });
});

it("opens the Chapter of a later result of another Chapter during the open, and selects its match", async () => {
  const workspace = await openWorkspace((server) => {
    server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_B]!, body: "Beta星辰" };
    server.texts[CHAPTER_C] = { ...server.texts[CHAPTER_C]!, body: "Gamma星辰" };
    server.search = [searchMatch(CHAPTER_B, BLOCK, 4, 6), searchMatch(CHAPTER_C, BLOCK, 5, 7)];
  });
  const [inB, inC] = await searchFor(workspace, "星辰");
  workspace.server.hold(READ_B);

  inB!.click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  inC!.click();
  workspace.server.release(READ_B);

  await expect.poll(() => workspace.shown().title).toBe("Chapter C");
  await expect.poll(() => selected(workspace.editor())).toEqual({ block: 0, from: 5, to: 7, text: "星辰" });
  expect(workspace.server.switches).toEqual([[CHAPTER, CHAPTER_C]]);
});

it("selects the match of a result that waits for a switch with Arrival Input after a Challenge rate limit", async () => {
  const workspace = await openWorkspace((server) => {
    server.texts[CHAPTER_C] = { ...server.texts[CHAPTER_C]!, body: "Gamma星辰" };
    server.search = [searchMatch(CHAPTER_C, BLOCK, 5, 7)];
  });
  await workspace.copy(CHAPTER_B);
  workspace.stopIdle();
  workspace.server.limited = true;
  workspace.server.hold(CHALLENGE);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(CHALLENGE)).toBe(true);
  await workspace.typeAtEnd("?");
  workspace.server.release(CHALLENGE);
  await expect.poll(() => workspace.waits.length).toBe(1);

  (await resultIn(workspace, CHAPTER_C)).click();
  workspace.server.acceptEdits = true;
  workspace.waits[0]!();

  await expect.poll(() => workspace.shown().title).toBe("Chapter C");
  await expect.poll(() => selected(workspace.editor())).toEqual({ block: 0, from: 5, to: 7, text: "星辰" });
  expect({ stored: workspace.server.texts[CHAPTER_B]!.body, switches: workspace.server.switches })
    .toEqual({ stored: "Beta?", switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER_C]] });
});

// #2354: the focus of a choice is the focus at the click. A waiting selection that runs later records no new focus, so
// a move of the focus by the page during the wait keeps the focus where it is.
it("selects no match of a result that waits for a switch with Arrival Input when the page moves the focus to the "
  + "composer during the wait", async () => {
  const workspace = await openWorkspace((server) => {
    server.texts[CHAPTER_C] = { ...server.texts[CHAPTER_C]!, body: "Gamma星辰" };
    server.search = [searchMatch(CHAPTER_C, BLOCK, 5, 7)];
  });
  await workspace.copy(CHAPTER_B);
  workspace.stopIdle();
  workspace.server.limited = true;
  workspace.server.hold(CHALLENGE);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(CHALLENGE)).toBe(true);
  await workspace.typeAtEnd("?");
  workspace.server.release(CHALLENGE);
  await expect.poll(() => workspace.waits.length).toBe(1);

  (await resultIn(workspace, CHAPTER_C)).click();
  const message = document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
  message.focus();
  workspace.server.acceptEdits = true;
  workspace.waits[0]!();

  await expect.poll(() => [workspace.shown().title, workspace.shown().editable]).toEqual(["Chapter C", true]);
  await new Promise(requestAnimationFrame);
  await new Promise(requestAnimationFrame);
  expect({ selected: selected(workspace.editor()).text, composer: document.activeElement === message,
    switches: workspace.server.switches }).toEqual({ selected: "", composer: true,
    switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER_C]] });
});

it.each([
  { input: "no Arrival Input", typed: false, switches: [[CHAPTER, CHAPTER_C]] },
  { input: "Arrival Input", typed: true, switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER_C]] },
])("opens the Chapter of a result clicked during a switch in the contents with $input, and selects its match",
  async ({ typed, switches }) => {
    const workspace = await openWorkspace((server) => {
      server.texts[CHAPTER_C] = { ...server.texts[CHAPTER_C]!, body: "Gamma星辰" };
      server.search = [searchMatch(CHAPTER_C, BLOCK, 5, 7)];
    });
    await workspace.copy(CHAPTER_B);
    workspace.stopIdle();
    workspace.server.hold(READ_B);
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
    if (typed) await workspace.typeAtEnd("?");

    (await resultIn(workspace, CHAPTER_C)).click();
    workspace.server.acceptEdits = true;
    workspace.server.release(READ_B);

    await expect.poll(() => workspace.shown().title).toBe("Chapter C");
    await expect.poll(() => selected(workspace.editor())).toEqual({ block: 0, from: 5, to: 7, text: "星辰" });
    expect({ stored: workspace.server.texts[CHAPTER_B]!.body, switches: workspace.server.switches })
      .toEqual({ stored: typed ? "Beta?" : "Beta", switches });
  });

it("opens no Chapter for a Proposal navigation that started during a switch in the contents before a click on a result"
  + " of the Arriving Chapter", async () => {
  const workspace = await openWorkspace((server) => {
    seedRun(server, CHAPTER_C, [RETURN_C]);
    server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_B]!, body: "Beta星辰" };
    server.search = [searchMatch(CHAPTER_B, BLOCK, 4, 6)];
  });
  await expect.poll(() => workspace.root.querySelector("[data-proposal-return]")?.tagName).toBe("BUTTON");
  await workspace.copy(CHAPTER_B);
  workspace.stopIdle();
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  // The navigation to Chapter C starts during the switch and waits for its Chapter read.
  workspace.server.hold(READ_C);
  workspace.root.querySelector<HTMLButtonElement>("[data-proposal-return]")!.click();
  await expect.poll(() => workspace.server.isHeld(READ_C)).toBe(true);

  (await resultIn(workspace, CHAPTER_B)).click();
  workspace.server.release(READ_B);
  await expect.poll(() => selected(workspace.editor())).toEqual({ block: 0, from: 4, to: 6, text: "星辰" });
  workspace.server.release(READ_C);
  await expect.poll(() => workspace.server.answered.includes(READ_C)).toBe(true);
  // A save after the read: the navigation sends no request after its read.
  workspace.server.acceptEdits = true;
  await workspace.typeAtEnd("!");
  await expect.poll(workspace.runIdle).toBe(true);
  await expect.poll(workspace.saveState).toBe("saved");

  expect({ title: workspace.shown().title, switches: workspace.server.switches })
    .toEqual({ title: "Chapter B", switches: [[CHAPTER, CHAPTER_B]] });
});

it("keeps the shown Chapter of a later result while the read of the Chapter of an earlier result is open, in a"
  + " read-only workspace", async () => {
  // The Journal does not open, so the tab opens in read-only local recovery.
  journalFaults.opens = 1;
  const workspace = await openWorkspace((server) => {
    server.search = [searchMatch(CHAPTER_B, BLOCK, 0, 2), searchMatch(CHAPTER, BLOCK, 0, 2)];
  }, { editable: false });
  // The group of the open Chapter A is first, so the rows are found by their Chapter.
  const rows = await searchFor(workspace, "Ba");
  const [inB, inA] = [CHAPTER_B, CHAPTER].map((id) => rows.find((row) => row.dataset.chapterId === id));
  workspace.server.hold(READ_B);
  inB!.click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);

  inA!.click();
  workspace.server.release(READ_B);

  await expect.poll(() => workspace.server.answered.includes(READ_B)).toBe(true);
  // The read gave its answer, and the page shows its result in the next frames.
  for (let frame = 0; frame < 5; frame += 1) await new Promise(requestAnimationFrame);
  expect(workspace.shown().title).toBe("Chapter A");
});

it.each([
  { action: "a key", typed: true },
  { action: "a click", typed: false },
  { action: "a caret move away and back", typed: false },
])("keeps the caret of $action in the Arriving Chapter after a click on a result of that Chapter",
  async ({ action, typed }) => {
  const workspace = await openWorkspace((server) => {
    // The match is at the end of a Block higher than the screen, so a move to it changes the position of the text.
    server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_B]!, body: `${FILLER}Beta星辰` };
    server.search = [searchMatch(CHAPTER_B, BLOCK, FILLER.length + 4, FILLER.length + 6)];
  });
  await workspace.copy(CHAPTER_B);
  workspace.stopIdle();
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);

  const text = () => workspace.editor().querySelector("p")!;
  const inB = await resultIn(workspace, CHAPTER_B);
  if (action === "a caret move away and back") await userEvent.click(text());
  inB.click();
  if (typed) await workspace.typeAtEnd("?");
  else if (action === "a click") await userEvent.click(text());
  else {
    workspace.editor().focus();
    await userEvent.keyboard("{ArrowLeft}{ArrowRight}");
  }
  const caret = getSelection()!.anchorOffset;
  const textTop = () => workspace.editor().querySelector("p")!.getBoundingClientRect().top;
  const top = textTop();
  workspace.server.acceptEdits = true;
  workspace.server.release(READ_B);

  await expect.poll(() => ({ title: workspace.ready().title, body: workspace.ready().body, editable:
    workspace.ready().editable })).toEqual({ title: "Chapter B", body: `${FILLER}Beta星辰${typed ? "?" : ""}`,
    editable: true });
  // The editor goes to a place in an effect after the frame that shows it.
  for (let frame = 0; frame < 5; frame += 1) await new Promise(requestAnimationFrame);
  expect({ selected: selected(workspace.editor()), top: textTop() })
    .toEqual({ selected: { block: 0, from: caret, to: caret, text: "" }, top });
  if (typed) {
    await expect.poll(workspace.runIdle).toBe(true);
    await expect.poll(workspace.saveState).toBe("saved");
  }
});

/** Chapters A, B, and C with `星辰` at the end, and a search result of the match in each. */
const withMatches = (server: Parameters<Parameters<typeof openWorkspace>[0] & object>[0]) => {
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: "Base星辰" };
  server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_B]!, body: "Beta星辰" };
  server.texts[CHAPTER_C] = { ...server.texts[CHAPTER_C]!, body: "Gamma星辰" };
  server.search = [searchMatch(CHAPTER, BLOCK, 4, 6), searchMatch(CHAPTER_B, BLOCK, 4, 6),
    searchMatch(CHAPTER_C, BLOCK, 5, 7)];
};
const MATCH = { "Chapter A": 4, "Chapter B": 4, "Chapter C": 5 };
const CHAPTER_OF = { "Chapter A": CHAPTER, "Chapter B": CHAPTER_B, "Chapter C": CHAPTER_C };

/** Waits until the editor shows `title` and selects its match, and gives the Set Current Chapter commands. */
async function shownMatch(workspace: Awaited<ReturnType<typeof openWorkspace>>, title: keyof typeof MATCH) {
  await expect.poll(() => ({ title: workspace.ready().title, editable: workspace.ready().editable,
    selected: selected(workspace.editor()) })).toEqual({ title, editable: true,
    selected: { block: 0, from: MATCH[title], to: MATCH[title] + 2, text: "星辰" } });
  // A navigation that the click ended changes nothing in the next frames. An editor that accepted no input before moved
  // the Block of the match into view, and the selection stays in view.
  for (let frame = 0; frame < 5; frame += 1) await new Promise(requestAnimationFrame);
  expect({ title: workspace.shown().title, selected: selected(workspace.editor()).text,
    inView: inView(getSelection()!.getRangeAt(0)) }).toEqual({ title, selected: "星辰", inView: true });
  return workspace.server.switches;
}

// The Proposal navigation goes to Chapter C. The shown Chapter is A, and a third Chapter is B.
it.each([
  { stage: "Chapter read", result: "Chapter A", switches: [] },
  { stage: "Chapter read", result: "Chapter C", switches: [[CHAPTER, CHAPTER_C]] },
  { stage: "Chapter read", result: "Chapter B", switches: [[CHAPTER, CHAPTER_B]] },
  { stage: "command", result: "Chapter A", switches: [[CHAPTER, CHAPTER_C], [CHAPTER_C, CHAPTER]] },
  { stage: "command", result: "Chapter C", switches: [[CHAPTER, CHAPTER_C]] },
  { stage: "command", result: "Chapter B", switches: [[CHAPTER, CHAPTER_C], [CHAPTER_C, CHAPTER_B]] },
] as const)("selects the match in $result of a result clicked while the $stage of a Proposal navigation waits",
  async ({ stage, result, switches }) => {
    const workspace = await openWorkspace((server) => { seedRun(server, CHAPTER_C, [RETURN_C]); withMatches(server); });
    await expect.poll(() => workspace.root.querySelector("[data-proposal-return]")?.tagName).toBe("BUTTON");
    const rows = await searchFor(workspace, "星辰");
    const held = stage === "command" ? SWITCH : READ_C;
    workspace.server.hold(held);
    workspace.root.querySelector<HTMLButtonElement>("[data-proposal-return]")!.click();
    await expect.poll(() => workspace.server.isHeld(held)).toBe(true);

    rows[Object.keys(MATCH).indexOf(result)]!.click();
    workspace.server.release(held);

    await expect.poll(() => workspace.server.answered.includes(held)).toBe(true);
    expect(await shownMatch(workspace, result)).toEqual(switches);
  });

// The switch goes to Chapter B. The shown Chapter is A.
it.each([
  { start: "a click in the contents", typed: false, result: "Chapter A", switches: [] },
  { start: "a click in the contents", typed: true, result: "Chapter A",
    switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER]] },
  { start: "a click in the contents", typed: true, result: "Chapter B", switches: [[CHAPTER, CHAPTER_B]] },
  { start: "a click on a result", typed: false, result: "Chapter A", switches: [] },
] as const)("selects the match in $result of a result clicked during a switch that $start started, Arrival Input $typed",
  async ({ start, typed, result, switches }) => {
    const workspace = await openWorkspace(withMatches);
    await workspace.copy(CHAPTER_B);
    workspace.stopIdle();
    workspace.server.hold(READ_B);
    (start === "a click on a result" ? await resultIn(workspace, CHAPTER_B) : workspace.button(CHAPTER_B)).click();
    await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
    if (typed) await workspace.typeAtEnd("?");

    (await resultIn(workspace, CHAPTER_OF[result])).click();
    workspace.server.acceptEdits = true;
    workspace.server.release(READ_B);

    expect(await shownMatch(workspace, result)).toEqual(switches);
    // The key is saved before the switch to Chapter A, or by the editor of Chapter B after the hand-over.
    if (typed) await expect.poll(() => (workspace.runIdle(), workspace.server.texts[CHAPTER_B]!.body)).toBe("Beta星辰?");
  });

// The hand-over of Arrival Input to the editor of Chapter B waits for the list of its open suggestions.
it.each([
  { result: "Chapter B", switches: [[CHAPTER, CHAPTER_B]] },
  { result: "Chapter C", switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER_C]] },
] as const)("selects the match in $result of a result clicked while a hand-over waits", async ({ result, switches }) => {
  const workspace = await openWorkspace(withMatches);
  await workspace.copy(CHAPTER_B);
  workspace.stopIdle();
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");
  workspace.server.hold(openProposals(CHAPTER_B));
  workspace.server.release(READ_B);
  await expect.poll(() => workspace.server.isHeld(openProposals(CHAPTER_B))).toBe(true);

  (await resultIn(workspace, CHAPTER_OF[result])).click();
  workspace.server.acceptEdits = true;
  workspace.server.release(openProposals(CHAPTER_B));

  expect(await shownMatch(workspace, result)).toEqual(switches);
  await expect.poll(() => (workspace.runIdle(), workspace.server.texts[CHAPTER_B]!.body)).toBe("Beta星辰?");
});

it("keeps the caret of a key typed in the shown Chapter after a click on its result during a switch in the contents",
  async () => {
    const workspace = await openWorkspace(withMatches);
    await workspace.copy(CHAPTER_B);
    workspace.stopIdle();
    workspace.server.hold(READ_B);
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);

    (await resultIn(workspace, CHAPTER)).click();
    // Chapter A is now the Arriving Chapter, and it accepts input.
    await expect.poll(() => ({ title: workspace.shown().title, editable: workspace.shown().editable }))
      .toEqual({ title: "Chapter A", editable: true });
    await workspace.typeAtEnd("?", CHAPTER);
    const caret = getSelection()!.anchorOffset;
    workspace.server.acceptEdits = true;
    workspace.server.release(READ_B);

    await expect.poll(() => ({ title: workspace.ready().title, body: workspace.ready().body,
      editable: workspace.ready().editable })).toEqual({ title: "Chapter A", body: "Base星辰?", editable: true });
    for (let frame = 0; frame < 5; frame += 1) await new Promise(requestAnimationFrame);
    expect(selected(workspace.editor())).toEqual({ block: 0, from: caret, to: caret, text: "" });
    await expect.poll(() => (workspace.runIdle(), workspace.server.texts[CHAPTER]!.body)).toBe("Base星辰?");
  });

it.each([
  { result: "the shown Chapter", chapterId: CHAPTER, title: "Chapter A" },
  { result: "another Chapter", chapterId: CHAPTER_B, title: "Chapter B" },
])("moves the Block of a result in $result into view and selects nothing in a read-only workspace",
  async ({ chapterId, title }) => {
    // The Journal does not open, so the tab opens in read-only local recovery.
    journalFaults.opens = 1;
    const workspace = await openWorkspace((server) => {
      server.texts[chapterId] = twoBlocks(server.texts[chapterId]!.revision, title, "开头星辰结尾");
      server.search = [searchMatch(chapterId, BLOCK_2, 2, 4)];
    }, { editable: false });
    const [row] = await searchFor(workspace, "星辰");

    row!.click();

    await expect.poll(() => workspace.shown().title).toBe(title);
    await expect.poll(() => inView(workspace.editor().querySelectorAll(":scope > p")[1]!)).toBe(true);
    expect({ text: selected(workspace.editor()).text, editable: workspace.shown().editable })
      .toEqual({ text: "", editable: false });
  });

it("keeps the text of an IME composition that the author confirms while the Arriving Chapter waits for it after a click"
  + " on its result", async () => {
  const workspace = await openWorkspace(withMatches);
  await workspace.copy(CHAPTER_B);
  workspace.stopIdle();
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  // A press on a result keeps the focus where it is, so the author clicks it during the composition.
  const inB = await resultIn(workspace, CHAPTER_B);
  focusManuscriptEnd(workspace.editor(), window);
  await applyImeComposition({ text: "zhong", replacementStart: 6, replacementEnd: 6, selectionStart: 5,
    selectionEnd: 5 });
  inB.click();
  const answered = workspace.server.answered.length;
  workspace.server.release(READ_B);
  // The editor of Chapter B waits for the end of the composition, and the author confirms the text.
  await expect.poll(() => workspace.server.answered.slice(answered).includes(SESSION_READ)).toBe(true);
  workspace.server.acceptEdits = true;
  await applyTrustedInput({ operation: "insert_text", text: "中" });

  await expect.poll(() => ({ title: workspace.ready().title, body: workspace.ready().body,
    editable: workspace.ready().editable })).toEqual({ title: "Chapter B", body: "Beta星辰中", editable: true });
  for (let frame = 0; frame < 5; frame += 1) await new Promise(requestAnimationFrame);
  expect(selected(workspace.editor())).toEqual({ block: 0, from: 7, to: 7, text: "" });
  await expect.poll(() => (workspace.runIdle(), workspace.server.texts[CHAPTER_B]!.body)).toBe("Beta星辰中");
});

it.each([
  { action: "a caret move in the shown Chapter", result: 0, switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER]] },
  { action: "a key in the Arriving Chapter", result: 2, switches: [[CHAPTER, CHAPTER_B], [CHAPTER_B, CHAPTER_C]] },
])("selects no match of a result after $action that came after the click", async ({ result, switches }) => {
  const workspace = await openWorkspace(withMatches);
  await workspace.copy(CHAPTER_B);
  workspace.stopIdle();
  const name = result === 0 ? SWITCH : READ_B;
  workspace.server.hold(name);
  // A switch from a result has no Arrival Input. A switch from the contents has Arrival Input, so a result waits.
  (result === 0 ? await resultIn(workspace, CHAPTER_B) : workspace.button(CHAPTER_B)).click();
  await expect.poll(() => workspace.server.isHeld(name)).toBe(true);
  if (result === 2) await workspace.typeAtEnd("?");

  (await resultIn(workspace, [CHAPTER, CHAPTER_B, CHAPTER_C][result]!)).click();
  if (result === 0) await userEvent.click(workspace.editor().querySelector("p")!);
  else await workspace.typeAtEnd("!");
  workspace.server.acceptEdits = true;
  workspace.server.release(name);

  const title = Object.keys(MATCH)[result];
  await expect.poll(() => ({ title: workspace.ready().title, editable: workspace.ready().editable }))
    .toEqual({ title, editable: true });
  for (let frame = 0; frame < 5; frame += 1) await new Promise(requestAnimationFrame);
  expect({ text: selected(workspace.editor()).text, switches: workspace.server.switches })
    .toEqual({ text: "", switches });
  if (result === 2) {
    await expect.poll(() => (workspace.runIdle(), workspace.server.texts[CHAPTER_B]!.body)).toBe("Beta星辰?!");
  }
});

it("selects the match of a result in the Arriving Chapter when the Chapter read gives a later Revision with the same "
  + "text", async () => {
  // The page has the look of the writing workspace: the editor is its own scroll box, as for the author. With no style,
  // the window is the scroll box, and the place of the match depends on the size of each part of the page.
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve) => { styles.onload = resolve; });
  document.head.append(styles);
  await loaded;
  onTestFinished(() => styles.remove());
  const workspace = await openWorkspace(withMatches);
  await workspace.copy(CHAPTER_B);
  workspace.stopIdle();
  workspace.server.texts[CHAPTER_B] = { ...workspace.server.texts[CHAPTER_B]!,
    revision: "018f0000-0000-7001-8000-000000209231" };
  workspace.server.hold(READ_B);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
  await workspace.typeAtEnd("?");

  (await resultIn(workspace, CHAPTER_B)).click();
  workspace.server.release(READ_B);

  // The read stops the input of the earlier Revision. That is not an action of the author.
  expect(await shownMatch(workspace, "Chapter B")).toEqual([[CHAPTER, CHAPTER_B]]);
});

it("moves the Block of a result into view in the Arriving Chapter that accepts no input while its read waits",
  async () => {
    const workspace = await openWorkspace((server) => {
      server.texts[CHAPTER_B] = twoBlocks(server.texts[CHAPTER_B]!.revision, "Chapter B", "开头星辰结尾");
      server.search = [searchMatch(CHAPTER_B, BLOCK_2, 2, 4)];
      // The copy has an open suggestion, so the Arriving Chapter accepts no input.
      server.lists[CHAPTER_B] = "018f0000-0000-7001-8000-000000209232";
    });
    await workspace.copy(CHAPTER_B);
    workspace.server.hold(READ_B);
    workspace.button(CHAPTER_B).click();
    await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);

    (await resultIn(workspace, CHAPTER_B)).click();

    await expect.poll(() => inView(workspace.editor().querySelectorAll(":scope > p")[1]!)).toBe(true);
    expect({ title: workspace.shown().title, editable: workspace.shown().editable,
      text: selected(workspace.editor()).text }).toEqual({ title: "Chapter B", editable: false, text: "" });
    workspace.server.release(READ_B);
    await expect.poll(() => ({ title: workspace.ready().title, editable: workspace.ready().editable,
      save: workspace.saveState() })).toEqual({ title: "Chapter B", editable: true, save: "saved" });
  });

it("moves the Block of an earlier result into view no second time after selections in the contents, in a read-only "
  + "workspace", async () => {
  journalFaults.opens = 1;
  const workspace = await openWorkspace((server) => {
    server.texts[CHAPTER_B] = twoBlocks(server.texts[CHAPTER_B]!.revision, "Chapter B", "开头星辰结尾");
    server.search = [searchMatch(CHAPTER_B, BLOCK_2, 2, 4)];
  }, { editable: false });
  const [row] = await searchFor(workspace, "星辰");
  const target = () => workspace.editor().querySelectorAll(":scope > p")[1]!;
  row!.click();
  await expect.poll(() => workspace.shown().title === "Chapter B" && inView(target())).toBe(true);

  await backToTree(workspace);
  workspace.button(CHAPTER).click();
  await expect.poll(() => workspace.shown().title).toBe("Chapter A");
  // The page is at its top, so the scroll anchor of the browser does not move it when the tall Block comes back.
  scrollTo(0, 0);
  workspace.button(CHAPTER_B).click();

  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  for (let frame = 0; frame < 5; frame += 1) await new Promise(requestAnimationFrame);
  expect(inView(target())).toBe(false);
});
