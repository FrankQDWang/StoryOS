import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { withCards } from "./card-button-harness.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, UNDO, openWorkspace } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, SECOND, THIRD, cards, click, open, page, suggest, useDecisionPage, type Workspace }
  from "./decision-page.ts";
import { BLOCK, CHAPTER } from "./scenario.ts";

// Issue 2577: undo and redo of the text take effect in the page at the key, and the Server gets an ordinary save. Each
// row of the state table of the issue that has a text step is a test here.
useDecisionPage();

const RENAME_B = `PATCH ${P}/chapters/${CHAPTER_B}`;
const undo = () => userEvent.keyboard("{Meta>}z{/Meta}");
const redo = () => userEvent.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
const hold = (count: number, key = "z") => userEvent.keyboard(`{Meta>}{${key}>${count}}{/${key}}{/Meta}`);
const end = (block: number) => applyTrustedInput({ operation: "click_block_end", block });
const count = ({ server }: Workspace, name: string) => server.requests.filter((item) => item === name).length;
const body = (workspace: Workspace) => workspace.shown().body;
/** The actions that each save after the first `from` ones takes back. */
const names = ({ server }: Workspace, from = 0) => server.editRequests.slice(from)
  .map((request) => request.compensated_source_sequence);
const saved = async (workspace: Workspace, text: string) => {
  await expect.poll(() => [body(workspace), workspace.server.texts[CHAPTER]!.body, workspace.saveState()],
    { timeout: 10_000 }).toEqual([text, text, "saved"]);
  expect(workspace.shown()).toMatchObject({ editable: true, alert: undefined });
};
const THREE = [[BLOCK, "Base"], [SECOND, "Second"], [THIRD, "Third"]]
  .map(([id, text]) => ({ manuscript_block_id: id!, text: text! }));
async function start(prepare: (server: Workspace["server"]) => void = () => {}) {
  return openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, undoEdits: true });
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks: THREE, body: "Base\nSecond\nThird" };
    prepare(server);
  });
}
const typed = async (workspace: Workspace, block: number, text: string) => {
  await end(block);
  await userEvent.keyboard(text);
  await expect.poll(() => workspace.saveState()).toBe("saved");
};
async function renameB(workspace: Workspace) {
  await click(`[data-chapter-menu="${CHAPTER_B}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard("{End}!{Enter}");
  await expect.poll(() => workspace.server.answered.includes(RENAME_B)).toBe(true);
  await expect.poll(() => workspace.button(CHAPTER_B).textContent).toBe("Chapter B!");
}
const titleB = (workspace: Workspace) => workspace.button(CHAPTER_B).textContent;

it("shows an undo and a redo in the frame of the key while the Server gives no answer", async () => {
  const workspace = await start();
  await typed(workspace, 0, "abc");
  workspace.server.silent = (name) => name.startsWith("POST");
  for (const [key, text] of [[undo, "Base\nSecond\nThird"], [redo, "Baseabc\nSecond\nThird"],
    [() => hold(1), "Base\nSecond\nThird"], [() => hold(1, "y"), "Baseabc\nSecond\nThird"]] as const) {
    const frame = new Promise((resolve) => {
      window.addEventListener("keydown", () => { requestAnimationFrame(() => { resolve(body(workspace)); }); }, { once: true });
    });
    await key();
    // The first frame is the one of the Command key.
    await frame;
    expect(body(workspace)).toBe(text);
  }
  expect(count(workspace, UNDO)).toBe(0);
});

it("takes typing directly after an undo, also while a save is in flight, and the save names what it takes back", async () => {
  const workspace = await start();
  await end(0);
  workspace.server.holdAnswer(AUTHOR_EDITS);
  await userEvent.keyboard("abc");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  await undo();
  expect(body(workspace)).toBe("Base\nSecond\nThird");
  workspace.server.release(AUTHOR_EDITS);
  await saved(workspace, "Base\nSecond\nThird");
  await userEvent.keyboard("wx");
  await saved(workspace, "Basewx\nSecond\nThird");
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  // New typing clears the redo, also in another paragraph.
  await typed(workspace, 1, "v");
  await redo();
  expect(body(workspace)).toBe("Base\nSecondv\nThird");
  expect([names(workspace), count(workspace, UNDO)]).toEqual([[undefined, "1", undefined, "3", undefined], 0]);
});

it("ends a run of typing at a caret move and at Enter, and a held key goes back to the start with no Author Undo", async () => {
  const workspace = await start();
  await typed(workspace, 0, "one two");
  await typed(workspace, 1, "x{Enter}y");
  // The caret goes away and comes back.
  for (const key of ["{ArrowLeft}", "{ArrowRight}"]) {
    await userEvent.keyboard(key);
    await new Promise(requestAnimationFrame);
  }
  await userEvent.keyboard("z");
  await saved(workspace, "Baseone two\nSecondx\nyz\nThird");
  const steps: string[] = [];
  for (let at = 0; at < 5; at += 1) { await undo(); steps.push(body(workspace)); }
  expect(steps).toEqual(["Baseone two\nSecondx\ny\nThird", "Baseone two\nSecondx\n\nThird", "Baseone two\nSecondx\nThird",
    "Baseone two\nSecond\nThird", "Base\nSecond\nThird"]);
  await hold(8, "y");
  await saved(workspace, "Baseone two\nSecondx\nyz\nThird");
  await hold(9);
  await saved(workspace, "Base\nSecond\nThird");
  expect(count(workspace, UNDO)).toBe(0);
});

it.each<[string, (workspace: Workspace) => Promise<unknown>, string]>([
  ["a paste of three lines", async (workspace) => {
    await end(1);
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "p\nq\nr");
    workspace.editor().dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, "Base\nSecondp\nq\nr\nThird"],
  ["a cut over two paragraphs", async () => {
    await end(0);
    await userEvent.keyboard("{Shift>}{ArrowRight}{ArrowRight}{ArrowRight}{/Shift}{Meta>}x{/Meta}");
  }, "Basecond\nThird"],
  ["a small heading", () => end(1).then(() => userEvent.keyboard("{Meta>}{Alt>}1{/Alt}{/Meta}")), "Base\nSecond\nThird"],
  ["a move of a paragraph", () => end(1).then(() => userEvent.keyboard("{Meta>}{ArrowUp}{/Meta}")), "Second\nBase\nThird"],
  ["a join with a small heading", async (workspace) => {
    await end(1);
    await userEvent.keyboard("{Meta>}{ArrowLeft}{/Meta}{Backspace}");
    await expect.poll(() => body(workspace)).toBe("BaseSecond\nThird");
  }, "BaseSecond\nThird"],
])("takes back and does again %s, with the Block IDs and the kinds", async (name, act, text) => {
  const workspace = await start((server) => {
    if (!name.endsWith("with a small heading")) return;
    server.texts[CHAPTER]!.blocks = THREE.map((block) => block.manuscript_block_id === SECOND
      ? { ...block, block_kind: "heading" as const } : block);
  });
  const blocks = () => workspace.server.texts[CHAPTER]!.blocks!.map(({ manuscript_block_id: id, text: item, block_kind }) =>
    [id, item, block_kind ?? "paragraph"]);
  const before = blocks();
  await act(workspace);
  await saved(workspace, text);
  await expect.poll(() => workspace.server.editRequests.length).toBeGreaterThan(0);
  const after = blocks();
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  expect(blocks()).toEqual(before);
  await redo();
  await saved(workspace, text);
  expect(blocks()).toEqual(after);
});

// The Server has no clear of a first line, so the undo sets the one that the paragraph showed.
it("takes a first line back to the one that the paragraph showed, and then the letter before it", async () => {
  const workspace = await start();
  const lines = () => workspace.server.texts[CHAPTER]!.blocks!.map((block) => block.first_line);
  await typed(workspace, 1, "x");
  await userEvent.keyboard("{Meta>}{ArrowLeft}{/Meta}{Backspace}");
  await expect.poll(lines).toEqual([undefined, "flush", undefined]);
  for (const [key, text, line] of [[undo, "Secondx", "indented"], [undo, "Second", "indented"], [redo, "Secondx", "indented"],
    [redo, "Secondx", "flush"]] as const) {
    await key();
    await saved(workspace, `Base\n${text}\nThird`);
    await expect.poll(lines).toEqual([undefined, line, undefined]);
  }
  expect(count(workspace, UNDO)).toBe(0);
});

it("gives a replaced selection back with its text", async () => {
  const workspace = await start();
  await end(1);
  await userEvent.keyboard("{Shift>}{ArrowLeft}{ArrowLeft}{/Shift}new");
  await saved(workspace, "Base\nSeconew\nThird");
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  expect(document.getSelection()!.toString()).toBe("nd");
  await userEvent.keyboard("!");
  await saved(workspace, "Base\nSeco!\nThird");
});

const mark = (text: string, from: number, to: number) => applyImeComposition({ text, replacementStart: from,
  replacementEnd: to, selectionStart: text.length, selectionEnd: text.length });
/** Types as an input method does: the marked texts, and then the confirmed text. */
async function compose(marks: readonly string[], text: string, from: number) {
  let last = from;
  for (const item of marks) { await mark(item, from, last); last = from + item.length; }
  await applyTrustedInput({ operation: "insert_text", text });
}
it.each<[string, [string[], string][]]>([
  ["pinyin", [[["n", "ni", "ni h", "ni hao"], "你好"], [["s", "shi", "shi jie"], "世界"]]],
  ["Japanese with two clauses", [[["わ", "わたしは", "私は", "私は学校へ"], "私は学校へ"], [["い", "いく", "行く"], "行く"]]],
  ["Korean", [[["ㅎ", "하", "한"], "한"], [["ㄱ", "그", "글"], "글"], [["ㅇ", "이"], "이"]]],
  ["a dead key", [[["´"], "é"], [["¨"], "ü"]]],
])("takes back a run of %s as one step, and the input goes on", async (_name, parts) => {
  const workspace = await start();
  await end(0);
  workspace.server.holdAnswer(AUTHOR_EDITS);
  let at = 4;
  for (const [marks, text] of parts) { await compose(marks, text, at); at += text.length; }
  const all = `Base${parts.map(([, text]) => text).join("")}\nSecond\nThird`;
  expect(body(workspace)).toBe(all);
  await undo();
  expect(body(workspace)).toBe("Base\nSecond\nThird");
  await redo();
  expect(body(workspace)).toBe(all);
  await undo();
  await compose(parts[0]![0], parts[0]![1], 4);
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  workspace.server.release(AUTHOR_EDITS);
  await saved(workspace, `Base${parts[0]![1]}\nSecond\nThird`);
});

it("leaves the keys to the input method during a composition", async () => {
  const workspace = await start();
  await end(0);
  await userEvent.keyboard("ab");
  await mark("ni", 6, 6);
  await undo();
  await redo();
  expect(body(workspace)).toBe("Baseabni\nSecond\nThird");
  await applyTrustedInput({ operation: "insert_text", text: "你" });
  await saved(workspace, "Baseab你\nSecond\nThird");
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
});

// ADR 0150: the saves of the undo steps leave the action before them as the latest one.
it.each<[string, string, (workspace: Workspace) => Promise<unknown>, (string | undefined)[]]>([
  ["a letter", "a", undo, [undefined, "2"]],
  // The two actions of the letter and its deletion leave no step in the page.
  ["a letter and its deletion", "a", () => userEvent.keyboard("{Backspace}"), [undefined, undefined, "2"]],
  ["a letter and its cut", "a", async (workspace) => {
    await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}{Meta>}x{/Meta}");
    await saved(workspace, "Base\nSecond\nThird");
    await undo();
    await saved(workspace, "Basea\nSecond\nThird");
    await undo();
  }, [undefined, undefined, "3", "2"]],
])("reaches the rename before %s", async (_name, text, back, expected) => {
  const workspace = await start();
  await renameB(workspace);
  await typed(workspace, 0, text);
  await back(workspace);
  await saved(workspace, "Base\nSecond\nThird");
  await undo();
  await expect.poll(() => titleB(workspace)).toBe("Chapter B");
  expect([names(workspace), count(workspace, UNDO)]).toEqual([expected, 1]);
});

it("stops a held key before a rename, and the next press takes the rename back", async () => {
  const workspace = await start();
  await renameB(workspace);
  await typed(workspace, 0, "ab");
  await hold(6);
  await saved(workspace, "Base\nSecond\nThird");
  expect([titleB(workspace), count(workspace, UNDO)]).toEqual(["Chapter B!", 0]);
  await undo();
  await expect.poll(() => titleB(workspace)).toBe("Chapter B");
});

it("takes the latest act back first: a rename, and then the letter before it", async () => {
  const workspace = await start();
  await typed(workspace, 0, "a");
  await renameB(workspace);
  await undo();
  await expect.poll(() => titleB(workspace)).toBe("Chapter B");
  expect(body(workspace)).toBe("Basea\nSecond\nThird");
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  expect([names(workspace), count(workspace, UNDO)]).toEqual([[undefined, "1"], 1]);
});

it("takes the letter after an Acceptance back, then the Acceptance, and then the letter before it", async () => {
  const workspace = await open(ONE);
  await typed(workspace, 2, "x");
  await click("[data-proposal-accept]");
  await expect.poll(() => [cards(), body(workspace), page(workspace)])
    .toEqual([[], "First new.\nSecond\nThirdx", { editable: true, save: "saved", retries: 0 }]);
  await typed(workspace, 1, "y");
  await undo();
  await saved(workspace, "First new.\nSecond\nThirdx");
  // The answer of the Server is not what this test proves, so it changes no text.
  const { authoritative_revision: _none, ...effect } = undoFixture.effect;
  Object.assign(workspace.server, { undo: true, undoAnswer: { ...undoFixture, effect, project: { ...undoFixture.project,
    open: { kind: "current_chapter", current_chapter_id: CHAPTER } } } });
  await undo();
  await expect.poll(() => count(workspace, UNDO)).toBe(1);
  await expect.poll(() => workspace.footer()).toBe("");
  expect(body(workspace)).toBe("First new.\nSecond\nThirdx");
  await undo();
  await saved(workspace, "First new.\nSecond\nThird");
  expect(count(workspace, UNDO)).toBe(1);
});

it("puts no letter back when the undo of the page is the latest action", async () => {
  const workspace = await start((server) => { server.compensates = false; });
  await typed(workspace, 0, "a");
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  await undo();
  await expect.poll(() => workspace.footer()).toBe("");
  await saved(workspace, "Base\nSecond\nThird");
  expect(count(workspace, UNDO)).toBe(0);
});

it("keeps the step for a paragraph with an open candidate, and changes no text there", async () => {
  const workspace = await start();
  await typed(workspace, 0, "x");
  suggest(workspace.server, ONE);
  await typed(workspace, 2, "y");
  await expect.poll(() => cards()).toEqual([FIRST_PART.operation_id]);
  await undo();
  expect(body(workspace)).toContain("Basex\n");
  expect(body(workspace)).toContain("Second\nThird");
  await undo();
  expect(body(workspace)).toContain("Basex\n");
  await expect.poll(() => document.querySelector(".block-proposal")?.textContent).toContain("请先接受或拒绝。");
  // No Author Undo takes a Rejection back, so the key goes on to the text.
  await click("[data-proposal-reject]");
  await expect.poll(() => [cards(), workspace.saveState()]).toEqual([[], "saved"]);
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  expect(count(workspace, UNDO)).toBe(0);
});

it("applies a step after another tab changed another paragraph, and never changes the text of the other tab", async () => {
  const workspace = await start((server) => { server.sessionBases = true; });
  await typed(workspace, 2, "x");
  await typed(workspace, 0, "y");
  const { server } = workspace;
  server.editElsewhere(CHAPTER);
  const blocks = server.texts[CHAPTER]!.blocks!.map((block) => block.manuscript_block_id === THIRD
    ? { ...block, text: "Elsewhere" } : block);
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: blocks.map((block) => block.text).join("\n") };
  await end(1);
  await userEvent.keyboard("z");
  await saved(workspace, "Basey\nSecondz\nElsewhere");
  await undo();
  await undo();
  await saved(workspace, "Base\nSecond\nElsewhere");
  await undo();
  await saved(workspace, "Base\nSecond\nElsewhere");
});

it("keeps the steps of a Chapter through a switch, and each Chapter has its own", async () => {
  const workspace = await start();
  await typed(workspace, 0, "x");
  for (const [id, title] of [[CHAPTER_C, "Chapter C"], [CHAPTER, "Chapter A"]] as const) {
    await userEvent.click(workspace.button(id));
    await expect.poll(() => [workspace.ready().title, workspace.ready().editable, "arriving" in workspace.ready(),
      workspace.saveState()]).toEqual([title, true, false, "saved"]);
    if (id === CHAPTER) break;
    await end(0);
    await redo();
    expect(body(workspace)).toBe("Gamma");
  }
  await end(1);
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
});

it("shows an undo at the key while the Chapter arrives, and saves it after the arrival", async () => {
  const workspace = await start();
  await typed(workspace, 0, "x");
  await userEvent.click(workspace.button(CHAPTER_C));
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready()]).toEqual(["Chapter C", false]);
  await workspace.copy(CHAPTER);
  const read = `GET ${P}/chapters/${CHAPTER}`;
  workspace.server.hold(read);
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready()]).toEqual(["Chapter A", true]);
  await end(1);
  await undo();
  expect([body(workspace), workspace.server.texts[CHAPTER]!.body]).toEqual(["Base\nSecond\nThird", "Basex\nSecond\nThird"]);
  workspace.server.release(read);
  await saved(workspace, "Base\nSecond\nThird");
  await redo();
  await saved(workspace, "Basex\nSecond\nThird");
  expect([names(workspace), count(workspace, UNDO)]).toEqual([[undefined, "1", undefined], 0]);
});

it("keeps the undone text with no network through a reload, and a reload has no step", async () => {
  const workspace = await start();
  await typed(workspace, 0, "abc");
  const { server } = workspace;
  server.refuse.add(AUTHOR_EDITS);
  await undo();
  await expect.poll(() => count(workspace, AUTHOR_EDITS)).toBe(2);
  await workspace.reload();
  expect(body(workspace)).toBe("Base\nSecond\nThird");
  await end(0);
  await redo();
  expect(body(workspace)).toBe("Base\nSecond\nThird");
  expect(count(workspace, UNDO)).toBe(0);
});

it("works from the page body, and the author types on in the manuscript", async () => {
  const workspace = await start();
  await typed(workspace, 0, "abc");
  (document.activeElement as HTMLElement).blur();
  await undo();
  expect(body(workspace)).toBe("Base\nSecond\nThird");
  (document.activeElement as HTMLElement).blur();
  await userEvent.keyboard("{Meta>}y{/Meta}");
  await userEvent.keyboard("d");
  await saved(workspace, "Baseabcd\nSecond\nThird");
});

it("takes back and does again an edit of the text of a candidate", async () => {
  await withCards("accept", async (view) => {
    const before = view.text();
    await view.caretInCandidate();
    await applyTrustedInput({ operation: "insert_text", text: "x" });
    const after = view.text();
    expect(after).not.toBe(before);
    for (const [key, text] of [[undo, before], [redo, after]] as const) {
      const sent = view.fake.edits.length + 1;
      await key();
      expect(view.text()).toBe(text);
      await expect.poll(() => view.fake.edits.length).toBe(sent);
      view.fake.releaseEdits();
      expect(await view.quiet()).toBe("ran");
      expect(view.text()).toBe(text);
    }
  }, undefined, { revisions: ["1", "2", "3"].map((at) => `018f0000-0000-7001-8000-00000025770${at}`) });
});
