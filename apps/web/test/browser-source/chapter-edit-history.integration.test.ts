import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { withCards, type View } from "./card-button-harness.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, PROPOSAL, SESSION_READ, UNDO, authorWaits, openProposals, openWorkspace }
  from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, RECOVERY, ROUTES, SECOND, THIRD, TWO, cards, click, lostAnswer, reroute, suggest, useDecisionPage, type Workspace }
  from "./decision-page.ts";
import { BLOCK, CHAPTER, projectUpdatedEvent } from "./scenario.ts";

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
const clickRenameB = async (typedTitle = "{End}!") => {
  await click(`[data-chapter-menu="${CHAPTER_B}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard(`${typedTitle}{Enter}`);
};
async function renameB(workspace: Workspace) {
  await clickRenameB();
  await expect.poll(() => workspace.server.answered.includes(RENAME_B)).toBe(true);
  await expect.poll(() => workspace.button(CHAPTER_B).textContent).toBe("Chapter B!");
}
const titleB = (workspace: Workspace) => workspace.button(CHAPTER_B).textContent;

it("gives the heading, the tab title, and the tree the earlier name after ⌘Z of a rename of the shown Chapter", async () => {
  const workspace = await start();
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => [workspace.shown().title, workspace.shown().editable]).toEqual(["Chapter B", true]);
  const seen = () => [titleB(workspace), workspace.shown().title, document.title.split(" · ")[0]];
  await renameB(workspace);
  expect(seen()).toEqual(["Chapter B!", "Chapter B!", "Chapter B!"]);
  await undo();
  await expect.poll(seen).toEqual(["Chapter B", "Chapter B", "Chapter B"]);
});

it("keeps the latest name of a removed Chapter in the heading and the tab title until another Chapter shows", async () => {
  const workspace = await start((server) => { server.deleteChapter = true; });
  workspace.button(CHAPTER_C).click();
  await expect.poll(() => [workspace.shown().title, workspace.shown().editable]).toEqual(["Chapter C", true]);
  // The tree read after the next command has the rename of another tab, and the Chapter read is from before it.
  workspace.server.texts[CHAPTER_C] = { ...workspace.server.texts[CHAPTER_C]!, title: "Chapter C!" };
  await renameB(workspace);
  const seen = () => [workspace.shown().title, document.title.split(" · ")[0]];
  await expect.poll(seen).toEqual(["Chapter C!", "Chapter C!"]);
  await click(`[data-chapter-menu="${CHAPTER_C}"]`);
  await click(`[data-delete-chapter="${CHAPTER_C}"]`);
  const frames = new Set([JSON.stringify(seen())]);
  await click(`[data-confirm-delete-chapter="${CHAPTER_C}"]`);
  while (workspace.shown().title !== "Chapter B!") {
    frames.add(JSON.stringify(seen()));
    await new Promise(requestAnimationFrame);
  }
  expect([...frames]).toEqual([JSON.stringify(["Chapter C!", "Chapter C!"])]);
  await expect.poll(seen).toEqual(["Chapter B!", "Chapter B!"]);
});

it("shows an undo and a redo in the frame of the key while the Server gives no answer", async () => {
  const workspace = await start();
  await typed(workspace, 0, "abc");
  workspace.server.silent = (name) => name.startsWith("POST");
  for (const [name, key, text] of [["⌘Z", undo, "Base\nSecond\nThird"], ["⇧⌘Z", redo, "Baseabc\nSecond\nThird"],
    ["⌘Z", undo, "Base\nSecond\nThird"], ["⌘Y", () => hold(1, "y"), "Baseabc\nSecond\nThird"]] as const) {
    // The text of the first frame after the press of the letter, and not of ⌘ or ⇧.
    const frame = new Promise((resolve) => {
      const pressed = ({ key: letter }: KeyboardEvent) => {
        if (!"zy".includes(letter.toLowerCase())) return;
        window.removeEventListener("keydown", pressed, true);
        requestAnimationFrame(() => { resolve(body(workspace)); });
      };
      window.addEventListener("keydown", pressed, true);
    });
    await key();
    expect([name, await frame]).toEqual([name, text]);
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

const lines = ({ server }: Workspace) => server.texts[CHAPTER]!.blocks!.map((block) => block.first_line);
const flush = async (workspace: Workspace, block: number) => {
  await applyTrustedInput({ operation: "click_block_start", block });
  await userEvent.keyboard("{Backspace}");
  await expect.poll(() => [lines(workspace)[block], workspace.saveState()]).toEqual(["flush", "saved"]);
};

/** The first line that each paragraph shows. */
const looks = (workspace: Workspace) => [...workspace.editor().querySelectorAll<HTMLElement>(":scope > p")]
  .map((item) => parseFloat(getComputedStyle(item).textIndent) > 0 ? "indented" : "flush");

it("lets a paragraph follow a later default of the Project again after the undo of its first line", async () => {
  const workspace = await start();
  await expect.poll(() => workspace.root.querySelector("[data-activity-processed-through]")
    ?.getAttribute("data-activity-processed-through")).toBe("0");
  await flush(workspace, 1);
  expect(looks(workspace)).toEqual(["indented", "flush", "indented"]);
  await undo();
  await expect.poll(() => [lines(workspace), workspace.saveState()]).toEqual([[undefined, undefined, undefined], "saved"]);
  expect(looks(workspace)).toEqual(["indented", "indented", "indented"]);
  Object.assign(workspace.server, { firstLine: "flush", projectRevision: 2,
    activity: [await projectUpdatedEvent("Project A", "2")] });
  // The page reads the Activity after a save.
  await typed(workspace, 2, "x");
  await expect.poll(() => looks(workspace)).toEqual(["flush", "flush", "flush"]);
  expect(lines(workspace)).toEqual([undefined, undefined, undefined]);
});

it.each<[string, (string | undefined)[], () => Promise<unknown>]>([
  ["a small heading", [undefined, "flush", undefined], async () => {
    await end(1);
    await userEvent.keyboard("{Meta>}{Alt>}1{/Alt}{/Meta}");
  }],
  ["删除段落 on the first paragraph", [undefined, "flush", undefined], async () => {
    await end(0);
    await applyTrustedInput({ operation: "paragraph_menu" });
    await click('[data-paragraph-action="delete"]');
  }],
])("gives each first line back with the undo of %s", async (_name, values, act) => {
  const workspace = await start((server) => {
    server.texts[CHAPTER]!.blocks = THREE.map((block, at) => values[at] === undefined ? block
      : { ...block, first_line: values[at] as "flush" });
  });
  const blocks = () => workspace.server.texts[CHAPTER]!.blocks!.map(({ manuscript_block_id: id, text, block_kind, first_line }) =>
    [id, text, block_kind ?? "paragraph", first_line]);
  const before = [blocks(), looks(workspace)];
  await act();
  await expect.poll(() => [workspace.server.editRequests.length, workspace.saveState()]).toEqual([1, "saved"]);
  expect(blocks()).not.toEqual(before[0]);
  await undo();
  await expect.poll(() => [workspace.server.editRequests.length, workspace.saveState()]).toEqual([2, "saved"]);
  expect([blocks(), looks(workspace)]).toEqual(before);
});

it("takes a first line back to the value from before each edit, and then the letter before them", async () => {
  const workspace = await start();
  await typed(workspace, 1, "x");
  await flush(workspace, 1);
  await userEvent.keyboard("{Tab}");
  await expect.poll(() => lines(workspace)).toEqual([undefined, "indented", undefined]);
  for (const [key, text, line] of [[undo, "Secondx", "flush"], [undo, "Secondx", undefined], [undo, "Second", undefined],
    [redo, "Secondx", undefined], [redo, "Secondx", "flush"]] as const) {
    await key();
    await saved(workspace, `Base\n${text}\nThird`);
    await expect.poll(() => lines(workspace)).toEqual([undefined, line, undefined]);
  }
  expect([names(workspace, 3), count(workspace, UNDO)]).toEqual([["3", "2", "1", undefined, undefined], 0]);
});

it("keeps the undone first line after a reload, and ⌘Z then takes the rename before it back", async () => {
  const workspace = await start();
  await renameB(workspace);
  await flush(workspace, 1);
  await undo();
  await expect.poll(() => [lines(workspace), workspace.saveState()]).toEqual([[undefined, undefined, undefined], "saved"]);
  await workspace.reload();
  await end(1);
  await undo();
  await expect.poll(() => [titleB(workspace), workspace.saveState(), workspace.footer()]).toEqual(["Chapter B", "saved", ""]);
  expect(lines(workspace)).toEqual([undefined, undefined, undefined]);
});

it("takes a first line back while the Chapter arrives, and saves it after the arrival", async () => {
  const workspace = await start();
  await flush(workspace, 1);
  await userEvent.click(workspace.button(CHAPTER_C));
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready()]).toEqual(["Chapter C", false]);
  await workspace.copy(CHAPTER);
  const read = `GET ${P}/chapters/${CHAPTER}`;
  workspace.server.hold(read);
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready()]).toEqual(["Chapter A", true]);
  await end(1);
  expect(looks(workspace)[1]).toBe("flush");
  await undo();
  // The page shows the undo before the Server has it.
  expect([looks(workspace)[1], lines(workspace)]).toEqual(["indented", [undefined, "flush", undefined]]);
  workspace.server.release(read);
  await saved(workspace, "Base\nSecond\nThird");
  await expect.poll(() => lines(workspace)).toEqual([undefined, undefined, undefined]);
  expect([names(workspace), count(workspace, UNDO)]).toEqual([[undefined, "1"], 0]);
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

const letters = (text: string) => userEvent.keyboard(text);
/** A composition of `text` after `from` letters, with a choice of `choice` milliseconds in the list of the input method. */
const chosen = async (marks: readonly string[], text: string, from: number, choice: number) => {
  let last = from;
  for (const item of marks) { await mark(item, from, last); last = from + item.length; }
  authorWaits(choice);
  await applyTrustedInput({ operation: "insert_text", text });
};
/** A composition whose text the editor gets after its end. */
const chosenLate = async (workspace: Workspace, text: string, choice: number) => {
  workspace.editor().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
  authorWaits(choice);
  workspace.editor().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: text }));
  await applyTrustedInput({ operation: "insert_text", text });
};
// Issue 2595: a pause of more than 500 ms between two inputs ends a step. `shown` has the text of the input and then the
// text after each ⌘Z, and ⇧⌘Z gives the same texts in the other direction.
it.each<[string, (workspace: Workspace) => Promise<unknown>, string[]]>([
  ["two groups of letters with 501 ms between them", async () => { await letters("ab"); authorWaits(501); await letters("cd"); },
    ["Baseabcd", "Baseab", "Base"]],
  ["letters with no pause", () => letters("abcd"), ["Baseabcd", "Base"]],
  ["letters with 500 ms between them", async () => {
    await letters("a"); authorWaits(500); await letters("b"); authorWaits(500); await letters("c");
  }, ["Baseabc", "Base"]],
  ["a composition with a long choice after a letter", async () => {
    await letters("a"); await chosen(["n", "ni"], "你", 5, 5000);
  }, ["Basea你", "Base"]],
  ["a composition with a long choice whose text comes after its end", async (workspace) => {
    await letters("a"); authorWaits(100); await chosenLate(workspace, "你", 5000);
  }, ["Basea你", "Base"]],
  ["two compositions with long choices and no pause between them", async () => {
    await chosen(["n", "ni"], "你", 4, 5000); await chosen(["h", "hao"], "好", 5, 5000);
  }, ["Base你好", "Base"]],
  ["two compositions with a pause between them", async () => {
    await chosen(["n", "ni"], "你", 4, 0); authorWaits(); await chosen(["h", "hao"], "好", 5, 0);
  }, ["Base你好", "Base你", "Base"]],
  ["a letter after a cancelled composition that took a long time", async () => {
    await letters("a"); await mark("n", 5, 5); authorWaits(); await applyImeComposition({ operation: "cancel" }); await letters("b");
  }, ["Baseab", "Basea", "Base"]],
  ["a letter, a pause, and its deletion", async () => { await letters("a"); authorWaits(); await letters("{Backspace}"); },
    ["Base", "Basea", "Base"]],
])("has a step for each run with no pause: %s", async (_name, act, shown) => {
  const workspace = await start();
  await end(0);
  await act(workspace);
  const first = () => body(workspace).split("\n")[0]!;
  const back = [first()];
  for (const _step of shown.slice(1)) { await undo(); back.push(first()); }
  expect(back).toEqual(shown);
  const again: string[] = [];
  for (const _step of shown.slice(1)) { await redo(); again.unshift(first()); }
  expect(again).toEqual(shown.slice(0, -1));
  await saved(workspace, `${shown[0]!}\nSecond\nThird`);
  expect(count(workspace, UNDO)).toBe(0);
});

it("takes two runs of one save and the rename before them back, each with its own press", async () => {
  const workspace = await start();
  await renameB(workspace);
  await typed(workspace, 0, "a");
  // The test ends the wait of each save, so the two runs are in one save on each host.
  workspace.stopIdle();
  const savedNow = async (text: string) => {
    await expect.poll(() => { workspace.runIdle(); return [body(workspace), workspace.server.texts[CHAPTER]!.body, workspace.saveState()]; })
      .toEqual([text, text, "saved"]);
  };
  authorWaits();
  await letters("b");
  authorWaits();
  await letters("c");
  await savedNow("Baseabc\nSecond\nThird");
  expect(workspace.server.editRequests.length).toBe(2);
  for (const text of ["Baseab", "Basea", "Base"]) {
    await undo();
    await savedNow(`${text}\nSecond\nThird`);
  }
  // The first undo is in the middle of a save, so it names nothing (ADR 0150).
  expect(names(workspace, 2)).toEqual([undefined, "3", "2"]);
  await reachesRename(workspace);
});

it("gives a letter back that the author deleted after its save and a pause, and then reaches the rename below", async () => {
  const workspace = await start();
  await renameB(workspace);
  await typed(workspace, 0, "a");
  authorWaits();
  await letters("{Backspace}");
  await saved(workspace, "Base\nSecond\nThird");
  await undo();
  await saved(workspace, "Basea\nSecond\nThird");
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  expect(names(workspace)).toEqual([undefined, undefined, "3", "2"]);
  await reachesRename(workspace);
});

it("takes a rename and then the two runs before it back, and each save names its own run", async () => {
  const workspace = await start();
  await typed(workspace, 0, "ab");
  authorWaits();
  await letters("cd");
  await saved(workspace, "Baseabcd\nSecond\nThird");
  await renameB(workspace);
  await reachesRename(workspace);
  await undo();
  await saved(workspace, "Baseab\nSecond\nThird");
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  expect(names(workspace)).toEqual([undefined, undefined, "2", "1"]);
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

const reachesRename = async (workspace: Workspace) => {
  await undo();
  await expect.poll(() => titleB(workspace)).toBe("Chapter B");
  expect(count(workspace, UNDO)).toBe(1);
};

it("reaches the rename below a letter and its deletion while the first paragraph has a candidate", async () => {
  const workspace = await start();
  await renameB(workspace);
  suggest(workspace.server, ONE);
  await typed(workspace, 2, "a");
  await expect.poll(() => cards()).toEqual([FIRST_PART.operation_id]);
  await userEvent.keyboard("{Backspace}");
  await expect.poll(() => [workspace.server.texts[CHAPTER]!.body, workspace.saveState()])
    .toEqual(["Base\nSecond\nThird", "saved"]);
  await reachesRename(workspace);
  expect([cards(), workspace.saveState()]).toEqual([[FIRST_PART.operation_id], "saved"]);
});

it("reaches a rename between two letters and their deletions, and no letter comes back", async () => {
  const workspace = await start();
  const pair = async (letter: string) => {
    await typed(workspace, 0, letter);
    await userEvent.keyboard("{Backspace}");
    await saved(workspace, "Base\nSecond\nThird");
  };
  await pair("a");
  await renameB(workspace);
  await pair("b");
  await reachesRename(workspace);
  await saved(workspace, "Base\nSecond\nThird");
  // Each save with no change names the later pair, and not the one before the rename.
  expect(names(workspace)).toEqual([undefined, undefined, undefined, undefined, "4"]);
});

const NO_WAY_BACK = "无法继续撤销：更早的操作不能撤销。";
it.each<[string, (workspace: Workspace) => Promise<unknown>, string[]]>([
  ["a redo", async (workspace) => {
    await renameB(workspace);
    await typed(workspace, 0, "a");
    await undo();
    await saved(workspace, "Base\nSecond\nThird");
    await redo();
    await saved(workspace, "Basea\nSecond\nThird");
  }, ["Base", "Chapter B"]],
  ["an undo of a part of a save", async (workspace) => {
    await renameB(workspace);
    workspace.server.holdAnswer(AUTHOR_EDITS);
    await end(0);
    await userEvent.keyboard("a");
    await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
    await userEvent.keyboard("b");
    await end(1);
    await userEvent.keyboard("c");
    workspace.server.release(AUTHOR_EDITS);
    await saved(workspace, "Baseab\nSecondc\nThird");
    expect(workspace.server.editRequests.length).toBe(2);
    await undo();
    await saved(workspace, "Baseab\nSecond\nThird");
  }, ["Base", "Chapter B"]],
  ["two undos in one save that give the saved text", async (workspace) => {
    await renameB(workspace);
    await typed(workspace, 0, "a");
    await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}{Meta>}x{/Meta}");
    await saved(workspace, "Base\nSecond\nThird");
    await undo();
    await saved(workspace, "Basea\nSecond\nThird");
    await redo();
    await saved(workspace, "Base\nSecond\nThird");
    const sent = workspace.server.editRequests.length;
    await hold(2);
    await expect.poll(() => workspace.server.editRequests.length).toBe(sent + 1);
    await saved(workspace, "Base\nSecond\nThird");
  }, ["Chapter B"]],
  ["a rename", async (workspace) => {
    await typed(workspace, 0, "a");
    await renameB(workspace);
  }, ["Chapter B", "Base"]],
  ["a letter from after a rename, at the same place as the letter before it", async (workspace) => {
    await typed(workspace, 0, "a");
    await renameB(workspace);
    await typed(workspace, 0, "b");
  }, ["Basea", "Chapter B", "Base"]],
  ["a letter that the author typed before the answer of a rename", async (workspace) => {
    workspace.server.holdAnswer(RENAME_B);
    await clickRenameB();
    await expect.poll(() => workspace.server.isHeld(RENAME_B)).toBe(true);
    await typed(workspace, 0, "a");
    workspace.server.release(RENAME_B);
    await expect.poll(() => workspace.server.answered.includes(RENAME_B)).toBe(true);
  }, ["Base", "Chapter B"]],
  ["a rename that the Server took after a later letter", async (workspace) => {
    workspace.server.hold(RENAME_B);
    await clickRenameB();
    await expect.poll(() => workspace.server.isHeld(RENAME_B)).toBe(true);
    await typed(workspace, 0, "a");
    workspace.server.release(RENAME_B);
    await expect.poll(() => workspace.server.answered.includes(RENAME_B)).toBe(true);
  }, ["Chapter B", "Base"]],
  ["a rename that another tab took back", async (workspace) => {
    await typed(workspace, 0, "a");
    await renameB(workspace);
    workspace.server.undoElsewhere();
  }, ["Base"]],
  ["an action of another tab after a rename", async (workspace) => {
    await typed(workspace, 0, "a");
    await renameB(workspace);
    workspace.server.act("tree", () => { workspace.server.texts[CHAPTER_B]!.title = "Chapter B?"; });
  }, ["Chapter B?", "Chapter B", "Base"]],
  ["a Barrier after a rename", async (workspace) => {
    await typed(workspace, 0, "a");
    await renameB(workspace);
    workspace.server.act("barrier");
  }, ["Base", NO_WAY_BACK]],
  ["an undo with an action of another tab in its range", async (workspace) => {
    await typed(workspace, 0, "a");
    workspace.server.act("tree", () => {});
  }, ["Base", NO_WAY_BACK]],
  ["an undo that the Server makes no Compensation", async (workspace) => {
    workspace.server.compensates = false;
    await renameB(workspace);
    await typed(workspace, 0, "a");
  }, ["Base", NO_WAY_BACK]],
  ["an undo of a first line", async (workspace) => {
    await renameB(workspace);
    await flush(workspace, 0);
  }, ["no first line", "Chapter B"]],
])("changes something or shows a sentence at each press when the latest action is %s", async (_name, act, expected) => {
  const workspace = await start();
  await act(workspace);
  const seen = () => [body(workspace).split("\n")[0], titleB(workspace), workspace.shown().alert,
    lines(workspace)[0] ?? "no first line"];
  const presses: unknown[] = [];
  for (const _press of expected) {
    const before = seen();
    await undo();
    await expect.poll(seen).not.toEqual(before);
    presses.push(seen().find((item, at) => item !== before[at]));
    await expect.poll(() => [workspace.saveState(), workspace.footer()]).toEqual(["saved", ""]);
  }
  expect(presses).toEqual(expected);
  // Only an act of the Server needs an Author Undo. A Barrier refuses the one for the rename before it.
  expect(count(workspace, UNDO)).toBe(expected.filter((shown) => shown.startsWith("Chapter")).length
    + (_name === "a Barrier after a rename" ? 1 : 0));
});

it.each<[string, (workspace: Workspace) => Promise<unknown>, string]>([
  ["Enter", async () => { await end(1); await userEvent.keyboard("{Enter}"); }, "Base\nSecond\n\nThird"],
  ["a move of the paragraph", async () => { await end(1); await userEvent.keyboard("{Meta>}{ArrowUp}{/Meta}"); }, "Second\nBase\nThird"],
])("keeps the text after %s, a letter, and its deletion apart from the step before", async (_name, act, text) => {
  const workspace = await start();
  await act(workspace);
  await userEvent.keyboard("x{Backspace}");
  await userEvent.keyboard("more");
  await undo();
  expect(body(workspace)).toBe(text);
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
});

it("gives the caret of the command back with the redo of 删除段落", async () => {
  const workspace = await start();
  await end(1);
  await applyTrustedInput({ operation: "paragraph_menu" });
  await click('[data-paragraph-action="delete"]');
  await expect.poll(() => body(workspace)).toBe("Base\nThird");
  await undo();
  expect(body(workspace)).toBe("Base\nSecond\nThird");
  await redo();
  await userEvent.keyboard("x");
  await saved(workspace, "Base\nxThird");
});

it("keeps the redo after a rename that changes nothing, and has no act for it", async () => {
  const workspace = await start();
  await typed(workspace, 0, "a");
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  await clickRenameB("{End}");
  await expect.poll(() => titleB(workspace)).toBe("Chapter B");
  await end(0);
  await redo();
  await saved(workspace, "Basea\nSecond\nThird");
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  // The page sends no request for such a rename.
  expect([count(workspace, UNDO), count(workspace, RENAME_B)]).toEqual([0, 0]);
});

it.each([["after", ["Chapter B!", "Base"]], ["before", ["Chapter B", "Basea"]]] as const)(
  "waits for the open save when the Server took it %s a rename", async (order, [title, text]) => {
  const workspace = await start();
  const { server } = workspace;
  // The save goes out first. Its answer comes after the answer of the rename.
  if (order === "after") server.hold(AUTHOR_EDITS);
  else server.holdAnswer(AUTHOR_EDITS);
  await end(0);
  await userEvent.keyboard("a");
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  await renameB(workspace);
  await undo();
  expect(count(workspace, UNDO)).toBe(0);
  server.release(AUTHOR_EDITS);
  await expect.poll(() => [titleB(workspace), body(workspace), workspace.saveState(), workspace.footer()])
    .toEqual([title, `${text}\nSecond\nThird`, "saved", ""]);
  expect(count(workspace, UNDO)).toBe(order === "after" ? 0 : 1);
});

it("knows that a rename went back also when a letter comes before the answer", async () => {
  const workspace = await start();
  await typed(workspace, 1, "x");
  await renameB(workspace);
  workspace.server.holdAnswer(UNDO);
  await undo();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await end(0);
  await userEvent.keyboard("a");
  workspace.server.release(UNDO);
  await saved(workspace, "Basea\nSecondx\nThird");
  await undo();
  await saved(workspace, "Base\nSecondx\nThird");
  // The answer closed the rename, so the next step goes at the key and needs no read.
  workspace.server.silent = (name) => name.startsWith("GET");
  await undo();
  await expect.poll(() => body(workspace)).toBe("Base\nSecond\nThird");
  workspace.server.silent = () => false;
  await saved(workspace, "Base\nSecond\nThird");
  expect([titleB(workspace), count(workspace, UNDO)]).toEqual(["Chapter B", 1]);
});

it.each([["接受", "accept", ONE, "First new."], ["撤回", "withdraw", { ...ONE, ...RECOVERY }, "Base"]] as const)(
  "takes the letter after %s back, then the decision, and then the letter before it", async (_name, control, fields, text) => {
  const workspace = await start();
  await typed(workspace, 2, "x");
  suggest(workspace.server, fields);
  await typed(workspace, 2, "w");
  await expect.poll(() => cards()).toEqual([FIRST_PART.operation_id]);
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => [cards(), body(workspace), workspace.saveState()])
    .toEqual([[], `${text}\nSecond\nThirdxw`, "saved"]);
  await typed(workspace, 1, "y");
  await undo();
  await saved(workspace, `${text}\nSecond\nThirdxw`);
  expect([cards(), count(workspace, UNDO)]).toEqual([[], 0]);
  await undo();
  await expect.poll(() => cards()).toEqual([FIRST_PART.operation_id]);
  await expect.poll(() => [workspace.server.texts[CHAPTER]!.body, workspace.saveState(), workspace.footer()])
    .toEqual(["Base\nSecond\nThirdxw", "saved", ""]);
  await undo();
  await expect.poll(() => workspace.server.texts[CHAPTER]!.body).toBe("Base\nSecond\nThird");
  expect([cards(), count(workspace, UNDO)]).toEqual([[FIRST_PART.operation_id], 1]);
});

const shownTitle = (workspace: Workspace) => workspace.ready().title;
/** Opens another Chapter, and waits until its editor takes input. */
const openChapter = async (workspace: Workspace, chapterId: string, title: string) => {
  await userEvent.click(workspace.button(chapterId));
  await expect.poll(() => [shownTitle(workspace), "arriving" in workspace.ready(), workspace.shown().editable])
    .toEqual([title, false, true]);
};
const treeTitles = () => [...document.querySelectorAll(".tree-panel [data-volume-title], .tree-panel [data-chapter-title]")]
  .map((item) => item.textContent);
const FIRST_TREE = ["Volume A", "Chapter A", "Chapter B", "Chapter C"];
const deleteC = async () => {
  await click(`[data-chapter-menu="${CHAPTER_C}"]`);
  await click('[data-menu-row="delete"]');
  await click(`[data-confirm-delete-chapter="${CHAPTER_C}"]`);
};
const submitVolume = async () => {
  await click("[data-add-chapter]");
  await click("[data-create-volume-action]");
  await userEvent.keyboard("New{Enter}");
};
/** Chapter A with a card on its first paragraph, after a letter in the second paragraph. */
const withCandidate = async (workspace: Workspace, fields: object = ONE) => {
  suggest(workspace.server, fields);
  await typed(workspace, 1, "v");
  await expect.poll(() => cards()).toEqual([FIRST_PART.operation_id]);
};
const candidate = () => document.querySelector(".block-proposal-text")?.textContent;
const typeInCandidate = async (workspace: Workspace, text: string) => {
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard(`{End}${text}`);
  await expect.poll(() => [workspace.saveState(), workspace.server.editRequests.at(-1)!.proposal_target != null])
    .toEqual(["saved", true]);
};
const accept = async (workspace: Workspace, text: string) => {
  await click("[data-proposal-accept]");
  await expect.poll(() => [cards(), body(workspace).split("\n")[0], workspace.saveState()]).toEqual([[], text, "saved"]);
  await expect.poll(() => count(workspace, openProposals(CHAPTER)))
    .toBe(workspace.server.answered.filter((name) => name === openProposals(CHAPTER)).length);
};
const UNDOING = "正在撤销…";

const withdraw = async (workspace: Workspace) => {
  await click("[data-proposal-withdraw]");
  await expect.poll(() => [cards(), workspace.shown().editable, workspace.saveState()]).toEqual([[], true, "saved"]);
};

it("moves no other step from an Author Undo to its result on the page", async () => {
  const workspace = await start();
  await typed(workspace, 2, "w");
  await typed(workspace, 0, "x");
  await withCandidate(workspace, { ...ONE, ...RECOVERY });
  await withdraw(workspace);
  workspace.server.holdAnswer(UNDO);
  await undo();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  workspace.server.hold(SESSION_READ);
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.server.isHeld(SESSION_READ)).toBe(true);
  for (const key of [undo, undo, redo]) await key();
  expect([body(workspace), workspace.footer()]).toEqual(["Basex\nSecondv\nThirdw", UNDOING]);
  workspace.server.release(SESSION_READ);
  await expect.poll(() => [cards(), workspace.server.texts[CHAPTER]!.body, workspace.saveState(), workspace.footer()])
    .toEqual([[FIRST_PART.operation_id], "Basex\nSecond\nThirdw", "saved", ""]);
  expect(count(workspace, UNDO)).toBe(1);
});

it("keeps a step of the text when a letter comes before the result of an Author Undo", async () => {
  const workspace = await start();
  const { server } = workspace;
  await typed(workspace, 2, "w");
  await typed(workspace, 0, "x");
  await withCandidate(workspace);
  await userEvent.keyboard("{Backspace}");
  await saved(workspace, "Basex\nSecond\nThirdw");
  await accept(workspace, "First new.");
  server.holdAnswer(UNDO);
  await undo();
  await expect.poll(() => server.isHeld(UNDO)).toBe(true);
  // The answer takes the act off the list, and the text of the Undo is still on its way.
  server.hold(SESSION_READ);
  server.release(UNDO);
  await expect.poll(() => server.isHeld(SESSION_READ)).toBe(true);
  await end(1);
  await userEvent.keyboard("z");
  await undo();
  expect(body(workspace)).toBe("Basex\nSecond\nThirdw");
  await undo();
  expect(body(workspace)).toBe("Basex\nSecond\nThirdw");
  server.release(SESSION_READ);
  await expect.poll(() => [cards(), body(workspace), server.texts[CHAPTER]!.body])
    .toEqual([[FIRST_PART.operation_id], "Basex\nSecond\nThirdw", "Basex\nSecond\nThirdw"]);
});

it.each(["waits", "takes a letter"])("keeps a step in a candidate until its card is back, when the author %s", async (does) => {
  const workspace = await start();
  await typed(workspace, 2, "x");
  await withCandidate(workspace);
  await typeInCandidate(workspace, "y");
  expect(candidate()).toBe("First new.y");
  await accept(workspace, "First new.y");
  const list = openProposals(CHAPTER);
  if (does === "waits") workspace.server.hold(list);
  else workspace.server.silent = (name) => name === list;
  const lists = count(workspace, list);
  await undo();
  await expect.poll(() => [body(workspace), count(workspace, list)]).toEqual(["Base\nSecondv\nThirdx", lists + 1]);
  if (does === "waits") {
    expect(workspace.footer()).toBe("");
    await undo();
    await redo();
    expect([body(workspace), workspace.footer()]).toEqual(["Base\nSecondv\nThirdx", ""]);
    workspace.server.release(list);
  } else {
    // The text takes a letter. The page still does not know the candidates.
    await end(2);
    await userEvent.keyboard("z");
    expect([body(workspace), workspace.footer()]).toEqual(["Base\nSecondv\nThirdxz", ""]);
    await undo();
    await saved(workspace, "Base\nSecondv\nThirdx");
    await undo();
    expect(body(workspace)).toBe("Base\nSecondv\nThirdx");
    workspace.server.silent = () => false;
    await typed(workspace, 2, "q");
    await expect.poll(() => cards()).toEqual([FIRST_PART.operation_id]);
    await undo();
  }
  await expect.poll(() => [candidate(), workspace.saveState(), workspace.footer()]).toEqual(["First new.y", "saved", ""]);
  await undo();
  await expect.poll(() => [candidate(), workspace.saveState()]).toEqual(["First new.", "saved"]);
  await undo();
  await expect.poll(() => workspace.server.texts[CHAPTER]!.body).toBe("Base\nSecond\nThirdx");
  expect(count(workspace, UNDO)).toBe(1);
});

it("takes the next letter back when the tree shows the undo of a rename, with no wait for the candidates", async () => {
  const workspace = await start();
  await typed(workspace, 0, "x");
  await renameB(workspace);
  const list = openProposals(CHAPTER);
  await expect.poll(() => count(workspace, list)).toBe(workspace.server.answered.filter((name) => name === list).length);
  workspace.server.hold(list);
  await undo();
  await expect.poll(() => [titleB(workspace), workspace.footer(), workspace.server.isHeld(list)]).toEqual(["Chapter B", "", true]);
  await undo();
  expect(body(workspace)).toBe("Base\nSecond\nThird");
  workspace.server.release(list);
  await saved(workspace, "Base\nSecond\nThird");
});

it.each(["ab", "abc"])("reaches a rename before the letters %s with their deletions", async (letters) => {
  const workspace = await start();
  await renameB(workspace);
  for (const letter of letters) {
    await typed(workspace, 0, letter);
    await userEvent.keyboard("{Backspace}");
    await saved(workspace, "Base\nSecond\nThird");
  }
  await reachesRename(workspace);
  await saved(workspace, "Base\nSecond\nThird");
  // One save takes each letter and its deletion back.
  expect(names(workspace)).toEqual([...[...letters].flatMap(() => [undefined, undefined]), "2"]);
});

const laterIn = (title: string) => `无法撤销：最近的修改在《${title}》里，请先到那一章撤销。`;

it("takes a delete back after a switch, and names the Chapter of the letter from before it", async () => {
  const workspace = await start((server) => { server.deleteChapter = true; });
  await typed(workspace, 0, "x");
  await deleteC();
  await expect.poll(treeTitles).toEqual(FIRST_TREE.slice(0, 3));
  await openChapter(workspace, CHAPTER_B, "Chapter B");
  await undo();
  await expect.poll(() => [treeTitles(), workspace.footer()]).toEqual([FIRST_TREE, ""]);
  await undo();
  await expect.poll(() => [workspace.shown().alert, workspace.footer()]).toEqual([laterIn("Chapter A"), ""]);
  expect([shownTitle(workspace), body(workspace), workspace.shown().editable]).toEqual(["Chapter B", "Beta", true]);
  // The sentence goes at the next input.
  await userEvent.click(workspace.editor());
  await userEvent.keyboard("{End}w");
  expect(workspace.shown().alert).toBeUndefined();
  await undo();
  await expect.poll(() => [body(workspace), workspace.saveState()]).toEqual(["Beta", "saved"]);
  await openChapter(workspace, CHAPTER, "Chapter A");
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  expect(count(workspace, UNDO)).toBe(1);
});

it("keeps a rename on the list while a later letter in another Chapter is in its way", async () => {
  const workspace = await start();
  await renameB(workspace);
  await typed(workspace, 0, "x");
  await openChapter(workspace, CHAPTER_B, "Chapter B!");
  for (const _press of ["first", "second"]) {
    await undo();
    await expect.poll(() => [workspace.shown().alert, workspace.footer()]).toEqual([laterIn("Chapter A"), ""]);
  }
  await workspace.reload();
  await expect.poll(() => workspace.shown().editable).toBe(true);
  await undo();
  await expect.poll(() => workspace.shown().alert).toBe(laterIn("Chapter A"));
  await openChapter(workspace, CHAPTER, "Chapter A");
  expect(workspace.shown().alert).toBeUndefined();
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  await undo();
  await expect.poll(() => [titleB(workspace), workspace.footer()]).toEqual(["Chapter B", ""]);
});

it("shows no sentence of an Author Undo in a new Chapter", async () => {
  const workspace = await start((server) => { server.deleteChapter = true; });
  await typed(workspace, 0, "x");
  await openChapter(workspace, CHAPTER_B, "Chapter B");
  await undo();
  await expect.poll(() => workspace.shown().alert).toBe(laterIn("Chapter A"));
  await createD(workspace);
  expect(workspace.shown().alert).toBeUndefined();
});

it("shows the place of the change after an Author Undo", async () => {
  const id = (index: number) => `018f0000-0000-7001-8000-0000002309${String(index).padStart(2, "0")}`;
  const blocks = Array.from({ length: 80 }, (_, index) => ({ manuscript_block_id: id(index), text: "Line" }));
  const workspace = await start((server) => {
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: blocks.map(({ text }) => text).join("\n") };
  });
  await end(0);
  await userEvent.keyboard("x");
  await expect.poll(() => [workspace.server.editRequests.length, workspace.saveState()]).toEqual([1, "saved"]);
  await workspace.reload();
  await end(79);
  const top = () => workspace.editor().querySelector("p")!.getBoundingClientRect().top;
  expect(top()).toBeLessThan(0);
  await undo();
  await expect.poll(() => [body(workspace).split("\n")[0], workspace.saveState()]).toEqual(["Line", "saved"]);
  await expect.poll(top).toBeGreaterThanOrEqual(0);
});

it("keeps a letter from before a rename while a later letter in another Chapter is in its way", async () => {
  const workspace = await start();
  await openChapter(workspace, CHAPTER_B, "Chapter B");
  const text = body(workspace);
  await userEvent.click(workspace.editor());
  await userEvent.keyboard("{End}z");
  await expect.poll(() => [workspace.server.texts[CHAPTER_B]!.body, workspace.saveState()]).toEqual([`${text}z`, "saved"]);
  await renameB(workspace);
  await openChapter(workspace, CHAPTER, "Chapter A");
  await typed(workspace, 0, "x");
  await openChapter(workspace, CHAPTER_B, "Chapter B!");
  // The rename stays between the two letters, so also a second press does not reach the letter of this Chapter.
  for (const _press of ["first", "second"]) {
    await undo();
    await expect.poll(() => [body(workspace), workspace.shown().alert, workspace.footer()])
      .toEqual([`${text}z`, laterIn("Chapter A"), ""]);
  }
  await openChapter(workspace, CHAPTER, "Chapter A");
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  await undo();
  await expect.poll(() => [titleB(workspace), workspace.footer()]).toEqual(["Chapter B", ""]);
  await openChapter(workspace, CHAPTER_B, "Chapter B");
  expect(body(workspace)).toBe(`${text}z`);
  await undo();
  await expect.poll(() => [workspace.server.texts[CHAPTER_B]!.body, workspace.saveState()]).toEqual([text, "saved"]);
  expect(count(workspace, UNDO)).toBe(1);
});

it("keeps a rename and the letter before it while a redo in another Chapter is in their way", async () => {
  const workspace = await start();
  await openChapter(workspace, CHAPTER_B, "Chapter B");
  const text = body(workspace);
  await userEvent.click(workspace.editor());
  await userEvent.keyboard("{End}z");
  await expect.poll(() => [workspace.server.texts[CHAPTER_B]!.body, workspace.saveState()]).toEqual([`${text}z`, "saved"]);
  await renameB(workspace);
  await openChapter(workspace, CHAPTER, "Chapter A");
  await typed(workspace, 0, "x");
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  await redo();
  await saved(workspace, "Basex\nSecond\nThird");
  await openChapter(workspace, CHAPTER_B, "Chapter B!");
  for (const _press of ["first", "second"]) {
    await undo();
    await expect.poll(() => [body(workspace), titleB(workspace), workspace.shown().alert, workspace.footer()])
      .toEqual([`${text}z`, "Chapter B!", laterIn("Chapter A"), ""]);
  }
  await openChapter(workspace, CHAPTER, "Chapter A");
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  await openChapter(workspace, CHAPTER_B, "Chapter B!");
  await undo();
  await expect.poll(() => [titleB(workspace), body(workspace), workspace.footer()]).toEqual(["Chapter B", `${text}z`, ""]);
  await undo();
  await expect.poll(() => [workspace.server.texts[CHAPTER_B]!.body, workspace.saveState()]).toEqual([text, "saved"]);
});

it.each([true, false])("names the Chapter of a later Rejection and changes nothing, with a letter to take back: %s", async (
  letter) => {
  const workspace = await start();
  await openChapter(workspace, CHAPTER_B, "Chapter B");
  const text = body(workspace);
  if (letter) {
    await userEvent.click(workspace.editor());
    await userEvent.keyboard("{End}z");
    await expect.poll(() => [workspace.server.texts[CHAPTER_B]!.body, workspace.saveState()]).toEqual([`${text}z`, "saved"]);
    // An act of the Server between the letter and the Rejection.
    await renameB(workspace);
  }
  await openChapter(workspace, CHAPTER, "Chapter A");
  await withCandidate(workspace);
  await click("[data-proposal-reject]");
  await expect.poll(() => [cards(), workspace.shown().editable, workspace.saveState()]).toEqual([[], true, "saved"]);
  await openChapter(workspace, CHAPTER_B, letter ? "Chapter B!" : "Chapter B");
  await undo();
  await expect.poll(() => [body(workspace), workspace.shown().alert, workspace.footer(), workspace.saveState()])
    .toEqual([letter ? `${text}z` : text, laterIn("Chapter A"), "", "saved"]);
  expect(count(workspace, UNDO)).toBe(0);
});

it("does a press of ⌘Z that came during an Author Undo after the first one passed over an act", async () => {
  const workspace = await start();
  await typed(workspace, 0, "x");
  await typed(workspace, 1, "y");
  await renameB(workspace);
  workspace.server.act("barrier");
  workspace.server.hold(UNDO);
  await undo();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await undo();
  expect(body(workspace)).toBe("Basex\nSecondy\nThird");
  workspace.server.release(UNDO);
  await saved(workspace, "Base\nSecond\nThird");
  expect([count(workspace, UNDO), titleB(workspace)]).toEqual([1, "Chapter B!"]);
});

it("ends the sentence of another Chapter at a rename", async () => {
  const workspace = await start();
  await typed(workspace, 0, "x");
  await openChapter(workspace, CHAPTER_B, "Chapter B");
  await undo();
  await expect.poll(() => workspace.shown().alert).toBe(laterIn("Chapter A"));
  await renameB(workspace);
  expect(workspace.shown().alert).toBeUndefined();
});

it("ends the sentence of an Author Undo at a decision", async () => {
  const workspace = await start();
  await withCandidate(workspace);
  workspace.server.act("barrier");
  // The first press takes the letter of the page back, and the second one reaches the Server.
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  await undo();
  await expect.poll(() => workspace.shown().alert).toBe("无法继续撤销：更早的操作不能撤销。");
  await click("[data-proposal-reject]");
  await expect.poll(() => cards()).toEqual([]);
  expect(workspace.shown().alert).toBeUndefined();
});

it("names no Chapter that the page does not know", async () => {
  // The action is there when the page loads. With no action at the load, the key does nothing (#2603).
  const workspace = await start((server) => {
    server.moveTo("018f0000-0000-7001-8000-000000230877");
    server.act("plain", () => {}, server.texts[CHAPTER]!);
    server.moveTo(CHAPTER);
  });
  await undo();
  await expect.poll(() => workspace.shown().alert).toBe("无法撤销：最近的修改在其他章节里，请先到那里撤销。");
});

it.each([false, true])("opens a deleted Chapter again only in place of the one that the delete opened, after another switch: %s", async (
  leaves) => {
  const workspace = await start((server) => { server.deleteChapter = true; });
  await openChapter(workspace, CHAPTER_C, "Chapter C");
  const text = body(workspace);
  await userEvent.click(workspace.editor());
  await userEvent.keyboard("{End}c");
  await expect.poll(() => [workspace.server.texts[CHAPTER_C]!.body, workspace.saveState()]).toEqual([`${text}c`, "saved"]);
  await deleteC();
  await expect.poll(() => [shownTitle(workspace), workspace.shown().editable, workspace.footer()])
    .toEqual(["Chapter B", true, ""]);
  if (leaves) await openChapter(workspace, CHAPTER, "Chapter A");
  await undo();
  await expect.poll(() => [treeTitles(), shownTitle(workspace), workspace.shown().editable, workspace.footer()])
    .toEqual([FIRST_TREE, leaves ? "Chapter A" : "Chapter C", true, ""]);
  await undo();
  if (leaves) await expect.poll(() => workspace.shown().alert).toBe(laterIn("Chapter C"));
  else await expect.poll(() => workspace.server.texts[CHAPTER_C]!.body).toBe(text);
});

it.each<[string, () => Promise<unknown>, string[]]>([
  ["a move of a Chapter", async () => {
    await click(`[data-chapter-menu="${CHAPTER_B}"]`);
    await click('[data-menu-row="up"]');
  }, ["Volume A", "Chapter B", "Chapter A", "Chapter C"]],
  ["a delete of a Chapter", deleteC, FIRST_TREE.slice(0, 3)],
  ["a new Volume", submitVolume, [...FIRST_TREE, "New"]],
])("takes the letter after %s back, then the command, and then the letter before it", async (_name, command, tree) => {
  const workspace = await start((server) => { server.deleteChapter = true; });
  await typed(workspace, 0, "x");
  await command();
  await expect.poll(treeTitles).toEqual(tree);
  await typed(workspace, 0, "y");
  await undo();
  await saved(workspace, "Basex\nSecond\nThird");
  expect(treeTitles()).toEqual(tree);
  await undo();
  await expect.poll(() => [treeTitles(), workspace.footer()]).toEqual([FIRST_TREE, ""]);
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  expect(count(workspace, UNDO)).toBe(1);
});

const createD = async (workspace: Workspace) => {
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await userEvent.keyboard("Chapter D{Enter}");
  await expect.poll(() => [shownTitle(workspace), workspace.shown().editable, workspace.footer()])
    .toEqual(["Chapter D", true, ""]);
};

it("takes a new Chapter back with its open, and then the letter before it", async () => {
  const workspace = await start((server) => { server.deleteChapter = true; });
  await typed(workspace, 0, "x");
  await createD(workspace);
  await undo();
  await expect.poll(() => [treeTitles(), shownTitle(workspace), workspace.shown().editable, workspace.footer()])
    .toEqual([FIRST_TREE, "Chapter A", true, ""]);
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
});

it("takes a new Chapter back and stays in the Chapter that the author opened after it", async () => {
  const workspace = await start((server) => { server.deleteChapter = true; });
  await createD(workspace);
  await openChapter(workspace, CHAPTER_B, "Chapter B");
  await undo();
  await expect.poll(() => [treeTitles(), shownTitle(workspace), workspace.shown().editable, workspace.footer()])
    .toEqual([FIRST_TREE, "Chapter B", true, ""]);
});

it("keeps a new Chapter with a letter in it, from another Chapter", async () => {
  const workspace = await start((server) => { server.deleteChapter = true; });
  await createD(workspace);
  // `userEvent.click` finds the editor by the text of its section, and the statistics line changes that text.
  await end(0);
  await userEvent.keyboard("d");
  await expect.poll(() => [body(workspace), workspace.saveState()]).toEqual(["d", "saved"]);
  await openChapter(workspace, CHAPTER, "Chapter A");
  await undo();
  await expect.poll(() => workspace.shown().alert).toBe(laterIn("Chapter D"));
  expect([treeTitles(), count(workspace, UNDO)]).toEqual([[...FIRST_TREE, "Chapter D"], 0]);
});

/** A letter in paragraph 1, two renames, and ⌘Z with its answer held. */
const undoRuns = async () => {
  const workspace = await start();
  await typed(workspace, 0, "x");
  await renameB(workspace);
  await clickRenameB();
  await expect.poll(() => titleB(workspace)).toBe("Chapter B!!");
  workspace.server.holdAnswer(UNDO);
  await undo();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  return workspace;
};
const rests = (workspace: Workspace, title: string, text: string) => expect.poll(() => [titleB(workspace), body(workspace),
  workspace.server.texts[CHAPTER]!.body, workspace.saveState(), workspace.footer()])
  .toEqual([title, `${text}\nSecond\nThird`, `${text}\nSecond\nThird`, "saved", ""]);

it("does each press of ⌘Z that came during an Author Undo, in the order of the acts", async () => {
  const workspace = await undoRuns();
  await undo();
  await undo();
  expect([titleB(workspace), count(workspace, UNDO)]).toEqual(["Chapter B!!", 1]);
  workspace.server.release(UNDO);
  await rests(workspace, "Chapter B", "Base");
  expect(count(workspace, UNDO)).toBe(2);
});

it.each<[string, (workspace: Workspace) => Promise<unknown>, string, string]>([
  ["⇧⌘Z after it", redo, "Chapter B!", "Basex"],
  ["a letter after it", async () => {
    await end(0);
    await userEvent.keyboard("q");
  }, "Chapter B!", "Basexq"],
])("does no press of ⌘Z with %s", async (_name, then, title, text) => {
  const workspace = await undoRuns();
  await undo();
  await then(workspace);
  await expect.poll(() => workspace.shown().alert).toBe(text === "Basexq" ? "这次没有撤销，请稍后再试。" : undefined);
  workspace.server.release(UNDO);
  await rests(workspace, title, text);
  expect(count(workspace, UNDO)).toBe(1);
  // The press is gone, also after a later Author Undo.
  if (text === "Basexq") {
    await undo();
    await rests(workspace, title, "Basex");
  }
  await undo();
  await rests(workspace, "Chapter B", "Basex");
});

it("does no press of a held key after an Author Undo", async () => {
  const workspace = await undoRuns();
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", metaKey: true, repeat: true,
    bubbles: true, cancelable: true }));
  workspace.server.release(UNDO);
  await rests(workspace, "Chapter B!", "Basex");
  expect(count(workspace, UNDO)).toBe(1);
});

it("does no press of ⌘Z after an Author Undo that changed nothing", async () => {
  const workspace = await start();
  await typed(workspace, 0, "x");
  await renameB(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await undo();
  workspace.server.undoElsewhere();
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.shown().alert, workspace.footer()]).toEqual(["这次没有撤销，请稍后再试。", ""]);
  await new Promise(requestAnimationFrame);
  expect(body(workspace)).toBe("Basex\nSecond\nThird");
  // The press is gone, also after a later Author Undo.
  const before = titleB(workspace);
  await clickRenameB();
  await expect.poll(() => [titleB(workspace), workspace.footer()]).toEqual([`${before}!`, ""]);
  await undo();
  await expect.poll(() => [count(workspace, UNDO), workspace.footer()]).toEqual([2, ""]);
  await new Promise(requestAnimationFrame);
  expect(body(workspace)).toBe("Basex\nSecond\nThird");
});

it("does the second press of ⌘Z in the Chapter that an Author Undo opened", async () => {
  const workspace = await start((server) => { server.deleteChapter = true; });
  await typed(workspace, 0, "x");
  await createD(workspace);
  workspace.server.holdAnswer(UNDO);
  await undo();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await undo();
  workspace.server.release(UNDO);
  await expect.poll(() => [treeTitles(), shownTitle(workspace), workspace.shown().editable, workspace.footer()])
    .toEqual([FIRST_TREE, "Chapter A", true, ""]);
  await saved(workspace, "Base\nSecond\nThird");
  expect(count(workspace, UNDO)).toBe(1);
});

it("puts the caret at the end of the paragraph whose first line an Author Undo changed", async () => {
  const workspace = await start();
  await flush(workspace, 0);
  await workspace.reload();
  await end(2);
  await undo();
  await expect.poll(() => [lines(workspace)[0], workspace.saveState(), workspace.footer()]).toEqual([undefined, "saved", ""]);
  await userEvent.keyboard("x");
  expect(body(workspace)).toBe("Basex\nSecond\nThird");
});

it.each([
  ["a letter in a paragraph", 0, 2, "x", "Bxase\nSecond\nThird"],
  ["a paragraph", 1, 6, "{Enter}", "Base\nSecondx\nThird"],
] as const)("puts the caret at the end of the change after the Author Undo of %s", async (_name, block, offset, keys, after) => {
  const workspace = await start();
  await applyTrustedInput({ operation: "click_block_start", block });
  await userEvent.keyboard("{ArrowRight}".repeat(block === 0 ? 1 : offset) + (keys === "x" ? "q" : keys));
  await expect.poll(() => [workspace.server.editRequests.length, workspace.saveState()]).toEqual([1, "saved"]);
  await workspace.reload();
  await end(2);
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  await userEvent.keyboard("x");
  expect(body(workspace)).toBe(after);
});

/** The text of each candidate of the page. */
const texts = () => [...document.querySelectorAll(".block-proposal-text")].map((item) => item.textContent);
const typeInPart = async (workspace: Workspace, part: number, text: string) => {
  await userEvent.click(document.querySelectorAll(".block-proposal-text")[part]!);
  await userEvent.keyboard(`{End}${text}`);
  await expect.poll(() => [workspace.saveState(), workspace.server.editRequests.at(-1)!.proposal_target != null])
    .toEqual(["saved", true]);
};
const pairInPart = async (workspace: Workspace, part: number) => {
  const before = texts();
  await typeInPart(workspace, part, "y");
  await userEvent.keyboard("{Backspace}");
  await expect.poll(() => [texts(), workspace.saveState()]).toEqual([before, "saved"]);
};

// The state rows of issue 2586. The act before each row is a rename, and the candidate opened before it.
it.each<[string, (workspace: Workspace) => Promise<unknown>, string[], (string | undefined)[]]>([
  ["a letter", (workspace) => typeInPart(workspace, 0, "y"), ["First new.", "Chapter B"], ["3"]],
  ["a run that two saves have", async (workspace) => {
    await typeInPart(workspace, 0, "y");
    await userEvent.keyboard("z");
    await expect.poll(() => [workspace.server.editRequests.length, workspace.saveState()]).toEqual([3, "saved"]);
  }, ["First new.", "Chapter B"], ["3"]],
  ["two steps in one save", async (workspace) => {
    await userEvent.click(document.querySelector(".block-proposal-text")!);
    await userEvent.keyboard("{End}y{Enter}");
    await expect.poll(() => [workspace.server.editRequests.length, workspace.saveState()]).toEqual([2, "saved"]);
  }, ["First new.y", "First new.", "Chapter B"], [undefined, "3"]],
  ["a letter, its save, a pause, and its deletion", async (workspace) => {
    await typeInPart(workspace, 0, "y");
    authorWaits();
    await userEvent.keyboard("{Backspace}");
    await expect.poll(() => [texts()[0], workspace.server.editRequests.length, workspace.saveState()]).toEqual(["First new.", 3, "saved"]);
  }, ["First new.y", "First new.", "Chapter B"], ["4", "3"]],
  ["two runs with a pause between them", async (workspace) => {
    await typeInPart(workspace, 0, "y");
    authorWaits();
    await userEvent.keyboard("z");
    await expect.poll(() => [workspace.server.editRequests.length, workspace.saveState()]).toEqual([3, "saved"]);
  }, ["First new.y", "First new.", "Chapter B"], ["4", "3"]],
  ["a redo", async (workspace) => {
    await typeInPart(workspace, 0, "y");
    await undo();
    await expect.poll(() => [texts(), workspace.saveState()]).toEqual([["First new.", "Second new."], "saved"]);
    await redo();
    await expect.poll(() => [texts(), workspace.saveState()]).toEqual([["First new.y", "Second new."], "saved"]);
  }, ["First new.", "Chapter B"], ["5"]],
  ["a letter and its deletion", (workspace) => pairInPart(workspace, 0), ["Chapter B"], ["3"]],
  ["a letter and its deletion in each part", async (workspace) => {
    await pairInPart(workspace, 0);
    await pairInPart(workspace, 1);
  }, ["Chapter B"], ["5", "3"]],
  ["a letter and its deletion in the Chapter and then in a candidate", async (workspace) => {
    await typed(workspace, 2, "a");
    await userEvent.keyboard("{Backspace}");
    await saved(workspace, "Base\nSecond\nThirdv");
    await pairInPart(workspace, 0);
  }, ["Chapter B"], ["5", "3"]],
  ["a letter in each part", async (workspace) => {
    await typeInPart(workspace, 0, "y");
    await typeInPart(workspace, 1, "z");
  }, ["Second new.", "First new.", "Chapter B"], ["4", "3"]],
  ["a letter and its 接受", async (workspace) => {
    await typeInPart(workspace, 0, "y");
    await click("[data-proposal-accept]");
    await expect.poll(() => [texts().length, workspace.saveState(), workspace.shown().editable]).toEqual([1, "saved", true]);
  }, ["First new.y", "First new.", "Chapter B"], ["3"]],
  ["a letter and its deletion in the Chapter and then in a part, after the 接受 of the other part", async (workspace) => {
    await click("[data-proposal-accept]");
    await expect.poll(() => [texts(), workspace.saveState(), workspace.shown().editable])
      .toEqual([["Second new."], "saved", true]);
    await typed(workspace, 2, "a");
    await userEvent.keyboard("{Backspace}");
    await expect.poll(() => [workspace.server.editRequests.length, workspace.saveState()]).toEqual([3, "saved"]);
    await pairInPart(workspace, 0);
  }, ["First new.", "Chapter B"], ["6", "4"]],
  // The Server makes the undo of the letter an ordinary edit, because another tab changed the second part after it.
  ["a letter with an edit of the other part in another tab after it", async (workspace) => {
    await typeInPart(workspace, 0, "y");
    workspace.server.act("plain", () => {});
  }, ["First new.", "Base\nSecond\nThird"], ["3", "1"]],
])("changes something or shows a sentence at each press when the latest act in a candidate is %s", async (
  _name, act, expected, taken) => {
  const workspace = await start();
  suggest(workspace.server, TWO);
  await typed(workspace, 2, "v");
  await expect.poll(texts).toEqual(["First new.", "Second new."]);
  await renameB(workspace);
  await act(workspace);
  const sent = workspace.server.editRequests.length;
  const seen = () => [...texts(), titleB(workspace), body(workspace), workspace.shown().alert];
  const presses: unknown[] = [];
  for (const _press of expected) {
    const before = seen();
    await undo();
    await expect.poll(seen).not.toEqual(before);
    presses.push(seen().find((item) => !before.includes(item)));
    await expect.poll(() => [workspace.saveState(), workspace.footer()]).toEqual(["saved", ""]);
  }
  expect([presses, names(workspace, sent)]).toEqual([expected, taken]);
});

it("keeps the undone letter of a candidate away after a reload, and ⌘Z then takes the rename before it back", async () => {
  const workspace = await start();
  await withCandidate(workspace);
  await renameB(workspace);
  await typeInCandidate(workspace, "y");
  await undo();
  await expect.poll(() => [candidate(), workspace.saveState()]).toEqual(["First new.", "saved"]);
  await workspace.reload();
  await expect.poll(candidate).toBe("First new.");
  await end(2);
  await reachesRename(workspace);
  await expect.poll(() => [candidate(), workspace.saveState(), workspace.footer()]).toEqual(["First new.", "saved", ""]);
});

it.each(["with a click in the text below", "from the page body"])(
  "puts the caret at the end of the change after the Author Undo of a letter in a candidate, and shows it: %s", async (from) => {
  const workspace = await start((server) => {
    const long = Array.from({ length: 60 }, (_line, at) => ({
      manuscript_block_id: `018f0000-0000-7001-8000-0000002586${String(at).padStart(2, "0")}`, text: `Line ${at}` }));
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks: [...THREE, ...long],
      body: [...THREE, ...long].map(({ text }) => text).join("\n") };
  });
  suggest(workspace.server, TWO);
  await typed(workspace, 2, "v");
  await expect.poll(texts).toEqual(["First new.", "Second new."]);
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{Home}{ArrowRight}q");
  await expect.poll(() => [texts(), workspace.saveState()]).toEqual([["Fqirst new.", "Second new."], "saved"]);
  await workspace.reload();
  await expect.poll(texts).toEqual(["Fqirst new.", "Second new."]);
  if (from === "from the page body") {
    workspace.editor().querySelectorAll(":scope > p")[62]!.scrollIntoView();
    expect(document.activeElement).toBe(document.body);
  } else await end(62);
  const inView = () => {
    const box = document.querySelector(".block-proposal-text")!.getBoundingClientRect();
    const middle = (box.top + box.bottom) / 2;
    return middle > 0 && middle < window.innerHeight;
  };
  expect(inView()).toBe(false);
  await undo();
  await expect.poll(() => [texts(), inView(), workspace.footer()]).toEqual([["First new.", "Second new."], true, ""]);
  await userEvent.keyboard("x");
  // The letter goes to the candidate that changed, on the page and at the Server.
  await expect.poll(() => [texts(), workspace.saveState()]).toEqual([["Fxirst new.", "Second new."], "saved"]);
  expect(workspace.server.editRequests.at(-1)!.proposal_target).toMatchObject({ operation_id: FIRST_PART.operation_id });
});

it("takes a letter in the first part while its undo is on its way and the undo of the second part settled", async () => {
  const workspace = await start();
  suggest(workspace.server, TWO);
  await typed(workspace, 2, "v");
  await expect.poll(texts).toEqual(["First new.", "Second new."]);
  await typeInPart(workspace, 0, "x");
  await typeInPart(workspace, 1, "y");
  const reads = () => workspace.server.answered.filter((name) => name === `GET ${P}/proposals/${PROPOSAL}`).length;
  const before = reads();
  workspace.server.hold(AUTHOR_EDITS);
  await undo();
  await undo();
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  workspace.server.release(AUTHOR_EDITS);
  workspace.server.hold(AUTHOR_EDITS);
  await expect.poll(() => [workspace.server.editRequests.length, workspace.server.isHeld(AUTHOR_EDITS)]).toEqual([4, true]);
  await expect.poll(reads).toBeGreaterThan(before);
  for (let frame = 0; frame < 5; frame += 1) await new Promise(requestAnimationFrame);
  expect(texts()).toEqual(["First new.", "Second new."]);
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}z");
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => [texts(), workspace.saveState(), workspace.shown().alert])
    .toEqual([["First new.z", "Second new."], "saved", undefined]);
});

it.each([["接受", "accept", ONE], ["撤回", "withdraw", { ...ONE, ...RECOVERY }]] as const)(
  "takes a letter in another Chapter from before %s back at the key", async (_name, control, fields) => {
  const workspace = await start();
  await openChapter(workspace, CHAPTER_B, "Chapter B");
  await userEvent.click(workspace.editor());
  await userEvent.keyboard("{End}w");
  await expect.poll(() => [workspace.server.texts[CHAPTER_B]!.body, workspace.saveState()]).toEqual(["Betaw", "saved"]);
  await openChapter(workspace, CHAPTER, "Chapter A");
  await withCandidate(workspace, fields);
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => [cards(), workspace.saveState(), workspace.shown().editable]).toEqual([[], "saved", true]);
  await openChapter(workspace, CHAPTER_B, "Chapter B");
  await undo();
  expect(body(workspace)).toBe("Beta");
  await expect.poll(() => workspace.server.texts[CHAPTER_B]!.body).toBe("Beta");
  expect(count(workspace, UNDO)).toBe(0);
});

it("keeps the redo of a Chapter when the retry of 撤回 for another Chapter succeeds there", async () => {
  const workspace = await start();
  await withCandidate(workspace, { ...ONE, ...RECOVERY });
  let lost = true;
  reroute(workspace.server, ROUTES.withdraw, (before, init) => lost ? lostAnswer() : before(init));
  await click("[data-proposal-withdraw]");
  await expect.poll(() => document.body.textContent).toContain("撤回结果尚未确认。请重试同一操作。");
  await openChapter(workspace, CHAPTER_B, "Chapter B");
  await userEvent.click(workspace.editor());
  await userEvent.keyboard("{End}w");
  await expect.poll(() => [workspace.server.texts[CHAPTER_B]!.body, workspace.saveState()]).toEqual(["Betaw", "saved"]);
  await undo();
  await expect.poll(() => [workspace.server.texts[CHAPTER_B]!.body, workspace.saveState()]).toEqual(["Beta", "saved"]);
  lost = false;
  await userEvent.click([...document.querySelectorAll("button")].find((button) => button.textContent === "重试撤回")!);
  await expect.poll(() => [document.body.textContent!.includes("重试撤回"), workspace.shown().editable, shownTitle(workspace)])
    .toEqual([false, true, "Chapter B"]);
  await redo();
  expect(body(workspace)).toBe("Betaw");
});

it("knows a new Volume when the read of the Frontier started before it", async () => {
  const workspace = await start();
  await renameB(workspace);
  workspace.server.holdAnswer(SESSION_READ);
  await undo();
  await expect.poll(() => workspace.server.isHeld(SESSION_READ)).toBe(true);
  await submitVolume();
  await expect.poll(() => treeTitles().at(-1)).toBe("New");
  // The command ends at the read of the tree after its answer.
  await expect.poll(() => workspace.server.answered.slice(workspace.server.answered.indexOf(`POST ${P}/volumes`) + 1)
    .includes(`GET ${P}/manuscript/tree`)).toBe(true);
  await new Promise(requestAnimationFrame);
  workspace.server.release(SESSION_READ);
  // The command ended the Undo that did not go out, so the next press takes the new Volume back.
  const renamed = FIRST_TREE.map((title) => title === "Chapter B" ? "Chapter B!" : title);
  await expect.poll(() => [treeTitles(), workspace.footer()]).toEqual([[...renamed, "New"], ""]);
  await undo();
  await expect.poll(() => [treeTitles(), workspace.footer()]).toEqual([renamed, ""]);
  await undo();
  await expect.poll(treeTitles).toEqual(FIRST_TREE);
});

it("has a step of its own for the text from after the submit of a Volume that waits", async () => {
  const workspace = await start();
  const { server } = workspace;
  // The first save is on its way, so the letters after it are in one later save.
  server.holdAnswer(AUTHOR_EDITS);
  await end(1);
  await userEvent.keyboard("q");
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  server.holdAnswer(RENAME_B);
  await clickRenameB();
  await expect.poll(() => server.isHeld(RENAME_B)).toBe(true);
  await end(0);
  await userEvent.keyboard("x");
  await submitVolume();
  await end(0);
  await userEvent.keyboard("y");
  server.release(RENAME_B);
  server.release(AUTHOR_EDITS);
  await saved(workspace, "Basexy\nSecondq\nThird");
  await expect.poll(() => server.answered.includes(`POST ${P}/volumes`)).toBe(true);
  const seen: string[] = [];
  for (const _press of ["Volume or letter", "Volume or letter"]) {
    const before = [body(workspace), treeTitles()];
    await undo();
    await expect.poll(() => [body(workspace), treeTitles()]).not.toEqual(before);
    await expect.poll(() => [workspace.saveState(), workspace.footer()]).toEqual(["saved", ""]);
    seen.push(body(workspace).split("\n")[0]!);
  }
  expect(seen).toContain("Basex");
});

it.each(["after", "before"])("has a rename between two letters in its place when the second letter comes %s the answer", async (order) => {
  const workspace = await start();
  const { server } = workspace;
  server.hold(RENAME_B);
  server.holdAnswer(RENAME_B);
  await clickRenameB();
  await expect.poll(() => server.isHeld(RENAME_B)).toBe(true);
  await typed(workspace, 0, "a");
  server.release(RENAME_B);
  await expect.poll(() => [server.texts[CHAPTER_B]!.title, server.isHeld(RENAME_B)]).toEqual(["Chapter B!", true]);
  const answered = async () => {
    server.release(RENAME_B);
    await expect.poll(() => server.answered.includes(RENAME_B)).toBe(true);
    await new Promise(requestAnimationFrame);
  };
  if (order === "after") await answered();
  await userEvent.keyboard("b");
  await saved(workspace, "Baseab\nSecond\nThird");
  if (order === "before") await answered();
  await expect.poll(() => titleB(workspace)).toBe("Chapter B!");
  await undo();
  await saved(workspace, "Basea\nSecond\nThird");
  await undo();
  await expect.poll(() => [titleB(workspace), workspace.footer()]).toEqual(["Chapter B", ""]);
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  expect(count(workspace, UNDO)).toBe(1);
});

it("sends one Author Undo for two renames before a Barrier", async () => {
  const workspace = await start();
  await renameB(workspace);
  await clickRenameB();
  // The name shows at the press, and the Barrier comes after the answer.
  await expect.poll(() => workspace.server.answered.filter((name) => name === RENAME_B).length).toBe(2);
  workspace.server.act("barrier");
  for (const _press of ["first", "second"]) {
    await undo();
    await expect.poll(() => [workspace.shown().alert, workspace.footer()]).toEqual([NO_WAY_BACK, ""]);
  }
  expect([titleB(workspace), count(workspace, UNDO)]).toEqual(["Chapter B!!", 1]);
});

it("knows from a refused Author Undo that another tab took the rename back", async () => {
  const workspace = await start();
  await typed(workspace, 0, "x");
  await renameB(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  workspace.server.undoElsewhere();
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.shown().alert, workspace.footer()]).toEqual(["这次没有撤销，请稍后再试。", ""]);
  workspace.server.silent = (name) => name.startsWith("GET");
  await undo();
  expect(body(workspace)).toBe("Base\nSecond\nThird");
  workspace.server.silent = () => false;
  await saved(workspace, "Base\nSecond\nThird");
});

it("puts no letter back when the undo of the page is the latest action", async () => {
  const workspace = await start((server) => { server.compensates = false; });
  await typed(workspace, 0, "a");
  await undo();
  await saved(workspace, "Base\nSecond\nThird");
  await undo();
  await expect.poll(() => workspace.shown().alert).toBe(NO_WAY_BACK);
  expect([body(workspace), workspace.footer(), count(workspace, UNDO)]).toEqual(["Base\nSecond\nThird", "", 0]);
  await userEvent.keyboard("b");
  await saved(workspace, "Baseb\nSecond\nThird");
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
  // The 拒绝 goes back first, and the step still waits for its paragraph.
  await click("[data-proposal-reject]");
  await expect.poll(() => [cards(), workspace.saveState(), workspace.shown().editable]).toEqual([[], "saved", true]);
  await undo();
  await expect.poll(() => [cards(), workspace.saveState(), count(workspace, UNDO)]).toEqual([[FIRST_PART.operation_id], "saved", 1]);
  expect(body(workspace)).toContain("Basex\n");
});

it("goes past a step whose text another tab changed to the step before it, and keeps the text of the other tab", async () => {
  const workspace = await start((server) => { server.sessionBases = true; });
  await typed(workspace, 1, "w");
  await typed(workspace, 2, "x");
  await typed(workspace, 0, "y");
  const { server } = workspace;
  server.editElsewhere(CHAPTER);
  const blocks = server.texts[CHAPTER]!.blocks!.map((block) => block.manuscript_block_id === THIRD
    ? { ...block, text: "Elsewhere" } : block);
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: blocks.map((block) => block.text).join("\n") };
  await end(1);
  await userEvent.keyboard("z");
  await saved(workspace, "Basey\nSecondwz\nElsewhere");
  await undo();
  await undo();
  await saved(workspace, "Base\nSecondw\nElsewhere");
  await undo();
  await saved(workspace, "Base\nSecond\nElsewhere");
  await undo();
  await expect.poll(() => workspace.shown().alert).toBe(NO_WAY_BACK);
  expect(body(workspace)).toBe("Base\nSecond\nElsewhere");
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

/** Lets each edit go until the page has nothing to save. */
const allSaved = async (view: View) => {
  let end: string | undefined;
  void view.quiet().then((kind) => { end = kind; });
  await expect.poll(() => { view.fake.releaseEdits(); return end; }).toBe("ran");
};
const REVISIONS = ["1", "2", "3", "4"].map((at) => `018f0000-0000-7001-8000-00000025770${at}`);
it("takes back and does again an edit of the text of a candidate, and Enter ends a run there", async () => {
  await withCards("accept", async (view) => {
    const before = view.text();
    await view.caretInCandidate();
    await applyTrustedInput({ operation: "insert_text", text: "x" });
    await applyTrustedInput({ operation: "enter" });
    const line = view.text();
    await applyTrustedInput({ operation: "insert_text", text: "y" });
    const after = view.text();
    expect(new Set([before, line, after]).size).toBe(3);
    for (const [key, text] of [[undo, line], [redo, after]] as const) {
      await key();
      expect(view.text()).toBe(text);
    }
    await allSaved(view);
    expect(view.text()).toBe(after);
  }, undefined, { revisions: REVISIONS });
});

it("goes on to the text of the Chapter after 拒绝 of a candidate that the author changed", async () => {
  await withCards("reject", async (view) => {
    const third = () => view.dom.querySelectorAll(":scope > p")[2]!.textContent;
    const text = third();
    await end(2);
    await applyTrustedInput({ operation: "insert_text", text: "abc" });
    await allSaved(view);
    const before = view.text();
    await view.caretInCandidate();
    await applyTrustedInput({ operation: "insert_text", text: "x" });
    expect(view.text()).not.toBe(before);
    await allSaved(view);
    view.button()!.click();
    await expect.poll(() => view.fake.heldAnswers()).toBe(1);
    view.fake.releaseAnswers();
    await view.ended();
    await expect.poll(() => view.card()).toBeNull();
    expect(third()).toBe(`${text}abc`);
    // The press can wait for the reads of the candidates (ADR 0151, rule 2).
    await undo();
    await expect.poll(third).toBe(text);
    await allSaved(view);
  }, undefined, { revisions: REVISIONS });
});
