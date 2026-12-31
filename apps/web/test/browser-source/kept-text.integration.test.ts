import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, asksToStay, authorWaits, openWorkspace } from "./chapter-arrival-harness.ts";
import { ONE, ROUTES, SECOND, THIRD, THIRD_PART, click, element, open as openPage, suggestOther, useDecisionPage, type Workspace } from "./decision-page.ts";
import { editInOtherTab, openSecondTab } from "./other-page-lock.ts";
import { BLOCK, CHAPTER, PROJECT } from "./scenario.ts";

// Each typed letter is one time on the Server, or one time in 本地恢复内容, for each way in which a page ends or changes
// while text waits. This file knows only the screen and the Server, and no form of the store of the browser (#2689).
useDecisionPage();

const candidates = () => [...document.querySelectorAll(".block-proposal-text")];
/** The two places of typing: the second paragraph, and the candidate of the third one. The candidate of the first is the one that the author accepts. */
const PLACES = {
  "the Chapter": { click: () => applyTrustedInput({ operation: "click_block_end", block: 1 }), row: (typed: string) =>
    ["正文修改 · 未能保存", `Base\nSecond${typed}\nThird`] },
  "a candidate": { click: () => userEvent.click(candidates().at(-1)!), row: (typed: string) =>
    ["候选修改 · 未能保存", `Third new.${typed}`] },
} as const;
type Place = keyof typeof PLACES;
const type = async (place: Place, text: string) => {
  await PLACES[place].click();
  await userEvent.keyboard(`{End}${text}`);
};

/** All text of the author: on the Server, on the screen, and in the list. */
const text = async ({ server, shown }: Workspace) => ({
  server: [server.texts[CHAPTER]!.body, (await server.candidateEdit!(THIRD_PART.operation_id, [])).before],
  screen: [shown().body, candidates().at(-1)?.textContent],
  list: [...document.querySelectorAll("[data-local-recovery] article")].map((row) =>
    [row.querySelector("p")!.textContent, row.querySelector("[data-local-recovery-text]")!.textContent]),
});
/** The Server and the screen have `typed` in the place, and the list has `rows`. The page takes input and shows no failure. */
const has = (workspace: Workspace, place: Place, typed: string, { first = "Base", rows = [] as (readonly string[])[] } = {}) => {
  const texts = [`${first}\nSecond${place === "the Chapter" ? typed : ""}\nThird`, `Third new.${place === "a candidate" ? typed : ""}`];
  return expect.poll(async () => ({ ...await text(workspace), editable: workspace.shown().editable, save: workspace.saveState(),
    failure: workspace.failure(), asks: asksToStay() }), { timeout: 10_000 })
    .toEqual({ server: texts, screen: texts, list: rows, editable: true, save: "saved", failure: "", asks: false });
};

/** The author comes back to the tab. */
const comesBack = () => {
  window.dispatchEvent(new Event("blur"));
  window.dispatchEvent(new Event("focus"));
  document.dispatchEvent(new Event("visibilitychange"));
};

const open = async () => {
  const workspace = await openPage(ONE, (server) => {
    Object.assign(server, { undoEdits: true, sessionBases: true });
    suggestOther(server);
  });
  await expect.poll(() => candidates().length).toBe(2);
  return workspace;
};

/** The state of the first letter, when the second letter waits behind it. `goes` lets the text go on. */
const STATES = {
  "that did not go": { starts: ({ stopIdle }) => { stopIdle(); }, waits: () => true,
    goes: ({ stopIdle, runIdle }) => { stopIdle(false); runIdle(); } },
  "that the Server has, with no answer": { starts: ({ server }) => { server.holdAnswer(AUTHOR_EDITS); },
    waits: ({ server }) => server.isHeld(AUTHOR_EDITS), goes: ({ server }) => { server.release(AUTHOR_EDITS); } },
  "with no network": { starts: ({ server }) => { server.refuse.add(AUTHOR_EDITS); }, waits: ({ server }) => server.saveKeys.length > 0,
    goes: ({ server }) => { server.refuse.delete(AUTHOR_EDITS); } },
} satisfies Record<string, Record<"starts" | "goes", (workspace: Workspace) => void> & { waits: (workspace: Workspace) => boolean }>;
type State = keyof typeof STATES;

type Way = { act: (workspace: Workspace, goes: () => void, place: Place) => Promise<void>; typed?: string };
const reloads = (options?: { crash: boolean }) => async (workspace: Workspace, goes: () => void) => {
  await workspace.reload(true, options);
  goes();
};
const presses = (keys: string): Way["act"] => async (_workspace, goes) => {
  await userEvent.keyboard(keys);
  goes();
};
const WAYS = {
  "no act": { act: async (_workspace, goes) => { goes(); } },
  "a reload": { act: reloads() },
  "a crash": { act: reloads({ crash: true }) },
  "a reload and one more letter": { act: async (workspace, goes, place) => {
    await workspace.reload(true);
    await expect.poll(() => candidates().length).toBe(2);
    await type(place, "c");
    await expect.poll(asksToStay).toBe(false);
    goes();
  }, typed: "abc" },
  "the deletion of the second letter": { act: presses("{Backspace}"), typed: "a" },
  "the deletion of the second letter and a reload": { act: async (workspace, goes) => {
    await userEvent.keyboard("{Backspace}");
    await expect.poll(asksToStay).toBe(false);
    await reloads()(workspace, goes);
  }, typed: "a" },
  "a take-over by a second tab": { act: async (_workspace, goes) => {
    const closeOtherTab = await editInOtherTab(PROJECT);
    await expect.poll(() => document.querySelector("[data-edit-here]")).not.toBeNull();
    goes();
    await click("[data-edit-here]");
    closeOtherTab();
  } },
  "a second tab that saves it": { act: async (workspace, goes, place) => {
    const second = await openSecondTab(workspace.fetchImpl);
    second.find("[data-edit-here]")!.click();
    await expect.poll(() => second.find("[data-edit-here]")).toBeNull();
    goes();
    const saved = place === "the Chapter" ? "Secondab" : "Third new.ab";
    await expect.poll(async () => [second.find("[data-save-state]")?.dataset.saveState, (await text(workspace)).server.join().includes(saved)],
      { timeout: 10_000 }).toEqual(["saved", true]);
    second.close();
    comesBack();
  } },
  "a closed Editor Session": { act: async (workspace, goes) => {
    for (const id of workspace.server.sessionIds()) workspace.server.closedSessions.add(id);
    await reloads()(workspace, goes);
  } },
  "接受 of another candidate": { act: async ({ server }, goes) => {
    // The decision waits for the text. With no network it waits for one try only, so the network is back before the click.
    if (server.refuse.has(AUTHOR_EDITS)) goes();
    await click("[data-proposal-accept]");
    goes();
    await expect.poll(() => server.answered.includes(ROUTES.accept)).toBe(true);
  } },
  "one ⌘Z": { act: presses("{Meta>}z{/Meta}"), typed: "a" },
  "two ⌘Z": { act: presses("{Meta>}zz{/Meta}"), typed: "" },
  "two ⌘Z and two ⇧⌘Z": { act: presses("{Meta>}zz{Shift>}zz{/Shift}{/Meta}") },
} satisfies Record<string, Way>;

it.each((Object.keys(PLACES) as Place[]).flatMap((place) => (Object.keys(STATES) as State[]).flatMap((state) =>
  (Object.keys(WAYS) as (keyof typeof WAYS)[]).map((way) => [place, state, way] as const))))(
  "keeps text in %s %s one time after %s", async (place, state, way) => {
    const workspace = await open();
    const { server } = workspace;
    const { act, typed = "ab" }: Way = WAYS[way];
    const { starts, waits, goes } = STATES[state];
    starts(workspace);
    await type(place, "a");
    await expect.poll(() => waits(workspace)).toBe(true);
    // The pause ends the undo step.
    authorWaits();
    await userEvent.keyboard("b");
    // The letters are in the browser.
    await expect.poll(asksToStay).toBe(false);
    await act(workspace, () => { goes(workspace); }, place);

    // The new Editor Session has the text. The key of a save with no result closes, and the text of a candidate then goes to the list.
    const closed = way === "a closed Editor Session" && place === "a candidate" && state === "with no network";
    const saved = closed ? "" : typed;
    const end = { first: way === "接受 of another candidate" ? "First new." : "Base",
      rows: closed ? [PLACES[place].row("ab")] : [] };
    await has(workspace, place, saved, end);
    // The page goes on, and one more load changes nothing.
    await type(place, "n");
    await has(workspace, place, `${saved}n`, end);
    await workspace.reload(true);
    await has(workspace, place, `${saved}n`, end);
    expect(server.unexpected).toEqual([]);
  });

it.each(Object.keys(PLACES) as Place[])("keeps 260 letters in %s that wait behind a save with no answer, also after a reload", async (place) => {
  const workspace = await open();
  const { server } = workspace;
  server.refuse.add(AUTHOR_EDITS);
  await type(place, "a");
  await expect.poll(() => server.saveKeys.length).toBeGreaterThan(0);
  const letters = "bcdefghijklmn".repeat(10);
  for (const _half of ["first", "second"]) {
    await userEvent.keyboard(letters);
    await expect.poll(() => [asksToStay(), workspace.shown().editable, workspace.shown().alert], { timeout: 20_000 })
      .toEqual([false, true, undefined]);
  }
  await workspace.reload(true);
  server.refuse.delete(AUTHOR_EDITS);
  await has(workspace, place, `a${letters}${letters}`);
});

const paragraphs = () => [...document.querySelectorAll<HTMLElement>("[data-manuscript-editor] > :is(p, h1)")];
const choose = async (action: string) => {
  const box = paragraphs()[0]!.getBoundingClientRect();
  paragraphs()[0]!.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: box.left + 20, clientY: box.top + 6 }));
  // The card stays open after a change of the first line.
  if (element("[data-paragraph-menu]") === null) await click("[data-paragraph-handle]");
  await click(`[data-paragraph-action="${action}"]`);
};
const [B, S, T] = ["Base", "Second", "Third"].map((name) => [name, undefined] as const) as [Line, Line, Line];
type Line = readonly [text: string, firstLine: string | undefined];
/** Each kind of input, and the paragraphs after it with their stored first line. */
const INPUTS: Record<string, readonly [act: () => Promise<unknown>, after: readonly Line[]]> = {
  "a paste with a new paragraph": [async () => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "1\n2");
    paragraphs()[1]!.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, [B, ["Second1", undefined], ["2", undefined], T]],
  "Enter and a letter": [() => userEvent.keyboard("{Enter}n"), [B, S, ["n", undefined], T]],
  "Enter over the start of the next paragraph, and a letter": [async () => {
    await userEvent.keyboard("{Shift>}{ArrowRight}{ArrowRight}{/Shift}{Enter}n");
  }, [B, S, ["nhird", undefined]]],
  "a deletion over two paragraphs": [() => userEvent.keyboard("{Shift>}{ArrowRight}{ArrowRight}{/Shift}{Backspace}"),
    [B, ["Secondhird", undefined]]],
  "a composition": [async () => {
    // The place in the text of the page, with two line breaks between two paragraphs.
    const at = "Base\n\nSecond".length;
    await applyImeComposition({ text: "ni", replacementStart: at, replacementEnd: at, selectionStart: 2, selectionEnd: 2 });
    await applyTrustedInput({ operation: "insert_text", text: "你" });
  }, [B, ["Second你", undefined], T]],
  "a letter in the middle of a word": [() => userEvent.keyboard("{Home}{ArrowRight}x"), [B, ["Sxecond", undefined], T]],
  "Enter in the last paragraph, and a letter in the first one": [async () => {
    await applyTrustedInput({ operation: "click_block_end", block: 2 });
    await userEvent.keyboard("{Enter}n");
    await applyTrustedInput({ operation: "click_block_end", block: 0 });
    await userEvent.keyboard("x");
  }, [["Basex", undefined], S, T, ["n", undefined]]],
  "a first line at Backspace, and a letter": [() => userEvent.keyboard("{Home}{Backspace}n"), [B, ["nSecond", "flush"], T]],
  "删除段落 of the first paragraph": [() => choose("delete"), [S, T]],
  "顶格 of the first paragraph and 删除段落": [async () => {
    await choose("flush");
    await choose("delete");
    // The first Block takes the place and the look of the next one.
  }, [["Second", "indented"], T]],
};
it.each([...Object.keys(INPUTS), "删除段落 of a heading that is the first paragraph"])("keeps %s one time behind a save with no answer, also after a reload", async (input) => {
  const [act, after] = INPUTS[input] ?? INPUTS["删除段落 of the first paragraph"]!;
  const blocks = [B, S, T].map(([line], at) => ({ manuscript_block_id: [BLOCK, SECOND, THIRD][at]!, text: line,
    ...at === 0 && input.includes("heading") ? { block_kind: "heading" as const } : {} }));
  const workspace = await openWorkspace((server) => {
    server.acceptEdits = true;
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: "Base\nSecond\nThird" };
  });
  const { server } = workspace;
  server.refuse.add(AUTHOR_EDITS);
  await applyTrustedInput({ operation: "click_block_end", block: 2 });
  await userEvent.keyboard("!");
  await expect.poll(() => server.saveKeys.length).toBeGreaterThan(0);
  await userEvent.keyboard("{Backspace}");
  await PLACES["the Chapter"].click();
  await userEvent.keyboard("{End}");
  await act();
  await expect.poll(asksToStay).toBe(false);
  const lines = after.map(([line]) => line);
  await expect.poll(() => paragraphs().map((paragraph) => paragraph.textContent)).toEqual(lines);
  await workspace.reload(true);
  expect(paragraphs().map((paragraph) => paragraph.textContent)).toEqual(lines);
  server.refuse.delete(AUTHOR_EDITS);
  await expect.poll(() => [server.texts[CHAPTER]!.blocks!.map((block) => [block.text, block.first_line]), workspace.saveState()],
    { timeout: 10_000 }).toEqual([after, "saved"]);
  expect(paragraphs().map((paragraph) => [paragraph.textContent, paragraph.localName])).toEqual(lines.map((line) => [line, "p"]));
  // No save writes a paragraph again that the author did not change. An input that ends in a join changed both paragraphs.
  const written = server.editRequests.flatMap((request) => (request.author_edit_units as { normalized_primitives: { text?: string }[] }[]))
    .flatMap((unit) => unit.normalized_primitives).map((primitive) => primitive.text ?? "");
  const joins = ["Enter over the start of the next paragraph, and a letter", "a deletion over two paragraphs"].includes(input);
  expect(written.filter((text) => (joins ? /Base|econd/ : /Base|econd|hird/).test(text))).toEqual([]);
});

it("keeps letters in a candidate and then in the Chapter one time, when both wait, also after a reload", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.refuse.add(AUTHOR_EDITS);
  await type("a candidate", "a");
  await expect.poll(() => server.saveKeys.length).toBeGreaterThan(0);
  await type("the Chapter", "b");
  await expect.poll(asksToStay).toBe(false);
  await workspace.reload(true);
  server.refuse.delete(AUTHOR_EDITS);
  const texts = ["Base\nSecondb\nThird", "Third new.a"];
  await expect.poll(async () => ({ ...await text(workspace), save: workspace.saveState() }), { timeout: 10_000 })
    .toEqual({ server: texts, screen: texts, list: [], save: "saved" });
});

it("refuses 接受 while a letter of its own candidate waits behind a lost save, and takes it after the save", async () => {
  const workspace = await openPage(ONE, (server) => { Object.assign(server, { undoEdits: true, sessionBases: true }); });
  const { server } = workspace;
  server.refuse.add(AUTHOR_EDITS);
  await userEvent.click(candidates()[0]!);
  await userEvent.keyboard("{End}a");
  await expect.poll(() => server.saveKeys.length).toBeGreaterThan(0);
  await userEvent.keyboard("b");
  await click("[data-proposal-accept]");
  await expect.poll(() => document.querySelector(".editor-panel")!.textContent).toContain("请先保存候选文字。");
  expect([candidates()[0]?.textContent, server.answered.includes(ROUTES.accept)]).toEqual(["First new.ab", false]);
  server.refuse.delete(AUTHOR_EDITS);
  await expect.poll(() => [workspace.saveState(), asksToStay()], { timeout: 10_000 }).toEqual(["saved", false]);
  await click("[data-proposal-accept]");
  await expect.poll(() => [candidates().length, server.texts[CHAPTER]!.body, workspace.shown().body, workspace.saveState()])
    .toEqual([0, "First new.ab\nSecond\nThird", "First new.ab\nSecond\nThird", "saved"]);
});

/** The Chapter of `texts`, whose first and last paragraph have an open candidate. */
const openLong = (texts: readonly string[]) => openPage(ONE, (server) => {
  server.undoEdits = true;
  const blocks = texts.map((line, at) => ({ text: line, manuscript_block_id: at === 0 ? BLOCK : at === texts.length - 1 ? THIRD
    : `018f0000-0000-7001-8000-00002689${String(at).padStart(4, "0")}` }));
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: texts.join("\n") };
  suggestOther(server);
});
const middle = Array.from({ length: 297 }, (_, at) => `Line ${at}`);
it.each([["of five", ["Base", "Second", "", "Fourth", "Third"]], ["of 300", ["Base", "Second", "", ...middle.slice(1), "Third"]]] as const)(
  "saves the deletion of the empty paragraph 3 %s, and no other paragraph is in it", async (_name, texts) => {
    const workspace = await openLong(texts);
    const { server } = workspace;
    const after = texts.filter((line) => line !== "").join("\n");
    server.refuse.add(AUTHOR_EDITS);
    await applyTrustedInput({ operation: "click_block_end", block: 1 });
    await userEvent.keyboard("!");
    await expect.poll(() => server.saveKeys.length).toBeGreaterThan(0);
    await userEvent.keyboard("{Backspace}");
    await applyTrustedInput({ operation: "click_block_end", block: 2 });
    await userEvent.keyboard("{Backspace}");
    await expect.poll(() => workspace.shown().body).toBe(after);
    await expect.poll(asksToStay).toBe(false);
    server.refuse.delete(AUTHOR_EDITS);
    const saved = () => expect.poll(() => [server.texts[CHAPTER]!.body === after, workspace.shown().body === after, workspace.saveState(),
      workspace.failure(), document.querySelectorAll("[data-local-recovery] article").length, candidates().length],
    { timeout: 10_000 }).toEqual([true, true, "saved", "", 0, 2]);
    await saved();
    await workspace.reload(true);
    await saved();
    // The Server takes 240 units at most.
    expect(Math.max(...server.editRequests.map((request) => (request.author_edit_units as unknown[]).length))).toBeLessThan(4);
  });

it.each(Object.keys(PLACES) as Place[])("takes the letter before back with one ⌘Z after a letter in %s and its deletion, which are two saves", async (place) => {
  const workspace = await open();
  await type(place, "a");
  await has(workspace, place, "a");
  authorWaits();
  await userEvent.keyboard("x");
  await has(workspace, place, "ax");
  await userEvent.keyboard("{Backspace}");
  await has(workspace, place, "a");
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await has(workspace, place, "");
  await workspace.reload(true);
  await has(workspace, place, "");
});

it("keeps the text that a second tab saved, when the store takes the last letter of the first tab only later", async () => {
  const workspace = await open();
  workspace.stopIdle();
  await type("the Chapter", "a");
  await expect.poll(asksToStay).toBe(false);
  // The store takes no write of the first tab.
  const spies = (["add", "put"] as const).map((name) => vi.spyOn(IDBObjectStore.prototype, name)
    .mockImplementation(() => { throw new DOMException("The disk is full.", "QuotaExceededError"); }));
  await userEvent.keyboard("z");
  await expect.poll(asksToStay).toBe(true);
  const second = await openSecondTab(workspace.fetchImpl);
  try {
    second.find("[data-edit-here]")!.click();
    const paragraph = () => second.tab.document.querySelectorAll<HTMLElement>("[data-manuscript-editor] > p")[1];
    await expect.poll(() => [paragraph()?.textContent, paragraph()?.isContentEditable], { timeout: 10_000 }).toEqual(["Seconda", true]);
    paragraph()!.parentElement!.focus();
    second.tab.getSelection()!.setBaseAndExtent(paragraph()!.firstChild!, 7, paragraph()!.firstChild!, 7);
    second.tab.document.execCommand("insertText", false, " more");
    await expect.poll(() => workspace.server.texts[CHAPTER]!.body, { timeout: 10_000 }).toBe("Base\nSeconda more\nThird");
  } finally {
    for (const spy of spies) spy.mockRestore();
    second.close();
  }
  // The author comes back to the first tab. The second tab has the store, so the text of the page goes to the list.
  comesBack();
  await expect.poll(() => document.querySelector("[data-read-only-line]")).toBeNull();
  // The browser asks only until the row is in the store.
  await expect.poll(() => [workspace.shown().body, asksToStay()]).toEqual(["Base\nSecondaz\nThird", false]);
  workspace.stopIdle(false);
  await workspace.reload(true);
  await has(workspace, "the Chapter", "a more", { rows: [PLACES["the Chapter"].row("az")] });
});

it.each(Object.keys(PLACES) as Place[])("puts the text in %s of two conflicts into two rows", async (place) => {
  const workspace = await open();
  const { server } = workspace;
  const rows: (readonly string[])[] = [];
  for (const letter of ["a", "b"]) {
    server.editConflict = "ownership_changed";
    await type(place, letter);
    await expect.poll(() => server.answered.filter((name) => name === AUTHOR_EDITS).length).toBe(rows.length + 1);
    server.editConflict = undefined;
    rows.push(PLACES[place].row(letter));
    await has(workspace, place, "", { rows });
  }
  await workspace.reload(true);
  await has(workspace, place, "", { rows });
});

it.each(Object.keys(PLACES) as Place[])("keeps text in %s one time when the disk is full, and then not", async (place) => {
  const workspace = await open();
  const spies = (["add", "put"] as const).map((name) => vi.spyOn(IDBObjectStore.prototype, name)
    .mockImplementation(() => { throw new DOMException("The disk is full.", "QuotaExceededError"); }));
  try {
    await type(place, "a");
    await expect.poll(() => [workspace.saveState(), asksToStay()]).toEqual(["needs_attention", true]);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  comesBack();
  await has(workspace, place, "a");
  await workspace.reload(true);
  await has(workspace, place, "a");
});
