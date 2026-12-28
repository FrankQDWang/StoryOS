import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, authorWaits, CHAPTER_C, openProposals, P, PROPOSAL, UNDO } from "./chapter-arrival-harness.ts";
import { acceptanceAnswer, rejectionAnswer } from "./decision-answer-fixture.ts";
import { answer, cards, click, decide, element, FIRST_PART, keyOf, ONE, open, OTHER_PART, page, PROPOSAL_READ, READY, RECOVERY, reroute, ROUTES,
  SECOND, sends, sentences, SESSION, suggestOther, THIRD_PART, TWO, useDecisionPage, type Server, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { rename, RENAME_B } from "./undo-decision-page.ts";

// Issue 2712: from the press of 接受 to its answer only the accepted paragraph takes no input, and the answer goes into the
// editor part of the page. The other paragraphs keep their text, their composition, and their caret.

useDecisionPage();

const part = (fields: object) => ({ manuscript_block_id: SECOND, operations: [{ ...FIRST_PART, manuscript_block_id: SECOND, candidate_text: "New", ...fields }] });
const KINDS = { "a replacement": [part({}), ["New"]], "two paragraphs": [part({ candidate_text: "New\nmore" }), ["New", "more"]],
  "a removal": [part({ operation_kind: "removal", candidate_text: "", explanation: "Long." }), []] } as const;
/** The paragraphs that the page shows. */
const shown = () => [...document.querySelectorAll<HTMLElement>("[data-manuscript-editor] > p")].map((item) => item.innerText.trim())
  .filter((item) => item !== "");
const paragraph = (word: string) => [...document.querySelectorAll<HTMLElement>("[data-manuscript-editor] > p")]
  .find((item) => item.innerText.startsWith(word))!;
const editor = () => element("[data-manuscript-editor]");
const compose = (text: string) => applyImeComposition({ text, selectionStart: text.length, selectionEnd: text.length });
const confirm = (text: string) => applyTrustedInput({ operation: "insert_text", text });
/** The paragraphs of the Server, with no empty one. */
const saved = ({ server }: Workspace) => server.texts[CHAPTER]!.body.split("\n").filter((text) => text !== "");
/** The rows of 本地恢复内容. */
const recovered = () => element("[data-local-recovery]")?.textContent;
const place = () => { const { focusNode, focusOffset } = getSelection()!; return [focusNode, focusOffset] as const; };
/** The text and the caret after the last act: the page shows `text`, the Server has it, and nothing went to the list. */
const rests = async (workspace: Workspace, text: readonly string[]) => {
  await expect.poll(() => [shown(), saved(workspace), page(workspace)]).toEqual([text, text, READY]);
  expect(recovered()).toBeUndefined();
};
/** A caret at the end of the paragraph that starts with `word`. */
const caretIn = async (word: string) => {
  await userEvent.click(paragraph(word));
  await userEvent.keyboard("{End}");
};

it.each((Object.keys(KINDS) as (keyof typeof KINDS)[]).flatMap((kind) => (["Base", "Third"] as const).flatMap((word) =>
  (["the state of the Session", "a new editor part"] as const).map((way) => [kind, word, way] as const))))(
  "keeps an open composition at the landing of %s, in the paragraph %s, with %s", async (kind, word, way) => {
    const [fields, middle] = KINDS[kind];
    const workspace = await open(fields, (server) => { server.noSessionState = way === "a new editor part"; });
    await decide(workspace, "accept");
    const part = editor();
    let ends = 0;
    document.addEventListener("compositionend", () => { ends += 1; }, { capture: true, once: true });
    await caretIn(word);
    await compose("zhong");
    await expect.poll(() => paragraph(word).innerText).toBe(`${word}zhong`);
    const before = place();
    await answer(workspace, "accept");
    await frames(20);
    expect([place()[0] === before[0], place()[1] === before[1], ends, editor() === part]).toEqual([true, true, 0, true]);
    await confirm("中文");
    if (way === "the state of the Session") {
      // The next composition starts at once.
      await compose("zi");
      await frames(5);
      await confirm("字");
      expect(editor()).toBe(part);
    } else await expect.poll(() => editor() === part).toBe(false);
    await userEvent.keyboard("q");
    const typed = `${word}中文${way === "a new editor part" ? "" : "字"}q`;
    await rests(workspace, word === "Base" ? [typed, ...middle, "Third"] : ["Base", ...middle, typed]);
  });
it("keeps a composition that starts while the Project opens again after 接受", async () => {
  const workspace = await open(part({}), (server) => { server.noSessionState = true; });
  await decide(workspace, "accept");
  const before = editor();
  workspace.server.hold(`GET ${P}`);
  await answer(workspace, "accept");
  await expect.poll(() => workspace.server.isHeld(`GET ${P}`)).toBe(true);
  await caretIn("Third");
  await compose("zhong");
  workspace.server.release(`GET ${P}`);
  await frames(30);
  expect([editor() === before, paragraph("Third").innerText]).toEqual([true, "Thirdzhong"]);
  await confirm("中文");
  await expect.poll(() => editor() === before).toBe(false);
  await userEvent.keyboard("q");
  await rests(workspace, ["Base", "New", "Third中文q"]);
});
it("takes a cancelled composition over the landing of 接受", async () => {
  const workspace = await open(part({}));
  await decide(workspace, "accept");
  await caretIn("Third");
  await compose("zhong");
  await answer(workspace, "accept");
  await frames(10);
  await applyImeComposition({ operation: "cancel" });
  await rests(workspace, ["Base", "New", "Third"]);
  await userEvent.keyboard("q");
  await rests(workspace, ["Base", "New", "Thirdq"]);
});
it.each(["the state of the Session", "a new editor part"])("keeps a selection and the place of the scroll with %s", async (way) => {
  const workspace = await open(part({}), (server) => { server.noSessionState = way === "a new editor part"; });
  const space = document.createElement("style");
  space.textContent = "[data-manuscript-editor] { padding: 2000px 0 !important; }";
  document.head.append(space);
  const scroller = [...document.querySelectorAll<HTMLElement>("*")].find((item) => item.contains(editor()) && item.scrollHeight > item.clientHeight + 500
    && getComputedStyle(item).overflowY !== "visible")!;
  await decide(workspace, "accept");
  // The End key would scroll the page.
  await userEvent.click(paragraph("Third"));
  await userEvent.keyboard("{ArrowLeft}{Shift>}{ArrowLeft}{ArrowLeft}{/Shift}");
  await frames(10);
  const before = [getSelection()!.toString(), getSelection()!.anchorOffset, scroller.scrollTop, document.activeElement === editor()];
  expect(before[0]).toBe("ir");
  await answer(workspace, "accept");
  await rests(workspace, ["Base", "New", "Third"]);
  await frames(5);
  expect([getSelection()!.toString(), getSelection()!.anchorOffset, scroller.scrollTop, document.activeElement === editor()]).toEqual(before);
  space.remove();
});

const refuses = (server: Server) => reroute(server, ROUTES.accept, async (_before, init) => jsonResponse(
  await acceptanceAnswer(String(init?.body), keyOf(init), SESSION, PROPOSAL, { kind: "refused", reason: "not_eligible" })));
const undo = () => userEvent.keyboard("{Meta>}z{/Meta}");
it.each(["applied", "refused"])("takes letters before, during, and after a 接受 that is %s, and ⌘Z in the order of the acts", async (end) => {
  const workspace = await open(ONE, (server) => {
    server.undoEdits = true;
    if (end === "refused") refuses(server);
  });
  const first = end === "applied" ? "First new." : "Base";
  await caretIn("Third");
  await userEvent.keyboard("1");
  await rests(workspace, ["Base", "Second", "Third1"]);
  await decide(workspace, "accept");
  authorWaits();
  await userEvent.click(paragraph("Third"));
  await userEvent.keyboard("{End}2");
  await frames(30);
  // The letter waits for the answer, with no save on the text from before it.
  expect([shown(), sends(workspace, AUTHOR_EDITS)]).toEqual([["First new.", "Second", "Third12"], 1]);
  const requests = workspace.server.requests.length;
  await answer(workspace, "accept");
  await rests(workspace, [first, "Second", "Third12"]);
  authorWaits();
  // The page did not open the Project again: the caret is where it was.
  await userEvent.keyboard("3");
  await rests(workspace, [first, "Second", "Third123"]);
  expect(workspace.server.requests.slice(requests).filter((name) => /POST .*(challenges|editor-sessions)$/.test(name))).toEqual([]);
  expect(cards().length).toBe(end === "applied" ? 0 : 1);
  const back = ["Third12", "Third1", ...end === "applied" ? ["Third1"] : [], "Third"].map((text, at) =>
    [end === "applied" && at < 2 ? "First new." : "Base", "Second", text]);
  for (const text of back) {
    await undo();
    await rests(workspace, text);
  }
  expect(sends(workspace, UNDO)).toBe(end === "applied" ? 1 : 0);
});

it.each([["accept", 1], ["accept", 2], ["reject", 1], ["reject", 2]] as const)(
  "takes only the letter back when %s before it is refused, with %i presses of ⌘Z before the answer", async (control, presses) => {
    const workspace = await open(ONE, (server) => {
      server.undoEdits = true;
      if (control === "accept") refuses(server);
      else reroute(server, ROUTES.reject, async (_before, init) => jsonResponse(
        await rejectionAnswer(String(init?.body), keyOf(init), SESSION, PROPOSAL, { kind: "refused", reason: "not_eligible" })));
    });
    await caretIn("Third");
    await userEvent.keyboard("1");
    await rests(workspace, ["Base", "Second", "Third1"]);
    await decide(workspace, control);
    await userEvent.keyboard("2");
    for (let count = 0; count < presses; count += 1) await undo();
    await answer(workspace, control);
    await rests(workspace, ["Base", "Second", "Third1"]);
    // The second press is for the decision, which has no result to take back. The sentence of the decision says so.
    await frames(10);
    expect([shown().at(-1), sends(workspace, UNDO), cards().length, sentences().length]).toEqual(["Third1", 0, 1, 1]);
  });
it("ends a run of typing at the press of 接受, also before the letter is saved", async () => {
  const workspace = await open(ONE, (server) => { server.undoEdits = true; });
  workspace.server.holdAnswer(AUTHOR_EDITS);
  workspace.server.holdAnswer(ROUTES.accept);
  await caretIn("Third");
  await userEvent.keyboard("1");
  await click("[data-proposal-accept]");
  await userEvent.keyboard("2");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
  await answer(workspace, "accept");
  await rests(workspace, ["First new.", "Second", "Third12"]);
  await undo();
  await rests(workspace, ["First new.", "Second", "Third1"]);
});
it("takes a run of typing over the landing of 接受 back with one ⌘Z, in two saves", async () => {
  const workspace = await open(ONE, (server) => { server.undoEdits = true; });
  await caretIn("Third");
  // The press of 接受 ends a run, with no pause.
  await userEvent.keyboard("1");
  await decide(workspace, "accept");
  await userEvent.keyboard("2");
  await answer(workspace, "accept");
  await rests(workspace, ["First new.", "Second", "Third12"]);
  await userEvent.keyboard("3");
  await rests(workspace, ["First new.", "Second", "Third123"]);
  expect(sends(workspace, AUTHOR_EDITS)).toBe(3);
  for (const text of [["First new.", "Second", "Third1"], ["Base", "Second", "Third1"], ["Base", "Second", "Third"]]) {
    await undo();
    await rests(workspace, text);
  }
});

const move = (operation: "move_block_up" | "move_block_down") => () => applyTrustedInput({ operation });
const keys = (text: string) => () => userEvent.keyboard(text);
const NOTHING = ["Base", "New", "Third"];
it.each<[string, string, () => Promise<unknown>, readonly string[]]>([
  ["a letter in it", "New", keys("z"), NOTHING],
  ["Backspace in it", "New", keys("{Backspace}"), NOTHING],
  ["Enter in it", "New", keys("{Enter}"), NOTHING],
  ["a composition in it", "New", async () => { await compose("zhong"); await confirm("中"); }, NOTHING],
  ["a paste in it", "New", async () => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "PASTE");
    getSelection()!.focusNode!.parentElement!.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, NOTHING],
  ["a move of it", "New", move("move_block_up"), NOTHING],
  ["a letter on a selection of the Chapter", "Base", keys("{Meta>}a{/Meta}z"), NOTHING],
  ["Delete before it", "Base", keys("{Delete}"), NOTHING],
  // The first Backspace takes the first-line indent away.
  ["Backspace after it", "Third", keys("{Home}{Backspace}{Backspace}"), NOTHING],
  ["a move of the paragraph before it down", "Base", move("move_block_down"), NOTHING],
  ["a move of the paragraph after it up", "Third", move("move_block_up"), ["Base", "Third", "New"]],
  ["Enter before it", "Base", keys("{Enter}z"), ["Base", "z", "New", "Third"]],
  ["Enter after it", "Third", keys("{Home}{Enter}z"), ["Base", "New", "zThird"]],
  ["the arrow keys over it, down", "Base", keys("{ArrowDown}{ArrowDown}{End}z"), ["Base", "New", "Thirdz"]],
  ["the arrow keys over it, up", "Third", keys("{ArrowUp}{ArrowUp}{End}z"), ["Basez", "New", "Third"]],
])("closes only the accepted paragraph before the answer: %s", async (_name, word, act, text) => {
  const workspace = await open(part({}));
  await decide(workspace, "accept");
  await caretIn(word);
  await act();
  await frames(5);
  expect([shown(), page(workspace).editable, element("[data-proposal-input-refused]")]).toEqual([text, true, null]);
  await answer(workspace, "accept");
  await rests(workspace, text);
});

it.each(["reject", "withdraw"] as const)("takes a letter in the paragraph of a %s before its answer", async (control) => {
  const workspace = await open(control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE);
  await decide(workspace, control);
  await caretIn("Base");
  await userEvent.keyboard("1");
  await answer(workspace, control);
  await rests(workspace, ["Base1", "Second", "Third"]);
  await userEvent.keyboard("2");
  await rests(workspace, ["Base12", "Second", "Third"]);
});
// The text is divided at the press of a decision, and not at its turn.
const other = (part: { operation_id: string }) => `.block-proposal[data-proposal-operation-id="${part.operation_id}"] [data-proposal-`;
it.each([["reject", "a letter", "1", ["Second1"]], ["reject", "a letter and Enter", "1{Enter}2", ["Second1", "2"]],
  ["rename", "a letter", "1", ["Second1"]], ["rename", "a letter and Enter", "1{Enter}2", ["Second1", "2"]]] as const)(
  "saves the text in the paragraph of a 拒绝 that waits behind a %s after it: %s", async (before, _name, typed, text) => {
    const workspace = await open(TWO);
    const { server } = workspace;
    const first = before === "reject" ? ROUTES.reject : RENAME_B;
    server.holdAnswer(first);
    if (before === "reject") await click(`${other(FIRST_PART)}reject]`);
    else await rename();
    await expect.poll(() => server.isHeld(first)).toBe(true);
    await click(`${other(OTHER_PART)}reject]`);
    await caretIn("Second");
    await userEvent.keyboard(typed);
    authorWaits();
    await frames(30);
    expect(sends(workspace, AUTHOR_EDITS)).toBe(0);
    server.release(first);
    await rests(workspace, ["Base", ...text, "Third"]);
    expect([sends(workspace, ROUTES.reject), cards().length]).toEqual(before === "reject" ? [2, 0] : [1, 1]);
  });
it.each(["the state of the Session", "a new editor part"])("takes two 接受 and the letter after each one back in the reverse order, with %s", async (way) => {
  const workspace = await open(TWO, (server) => { Object.assign(server, { undoEdits: true, noSessionState: way === "a new editor part" }); });
  const { server } = workspace;
  server.holdAnswer(ROUTES.accept);
  await click(`${other(FIRST_PART)}accept]`);
  await expect.poll(() => server.isHeld(ROUTES.accept)).toBe(true);
  await caretIn("Third");
  await userEvent.keyboard("1");
  await click(`${other(OTHER_PART)}accept]`);
  await caretIn("Third");
  await userEvent.keyboard("2");
  authorWaits();
  await frames(30);
  expect(sends(workspace, AUTHOR_EDITS)).toBe(0);
  server.release(ROUTES.accept);
  await rests(workspace, ["First new.", "Second new.", "Third12"]);
  expect(sends(workspace, AUTHOR_EDITS)).toBe(2);
  for (const text of [["First new.", "Second new.", "Third1"], ["First new.", "Second", "Third1"], ["First new.", "Second", "Third"], ["Base", "Second", "Third"]]) {
    await undo();
    await rests(workspace, text);
  }
});
it("holds a letter from the press of 撤回 to its end", async () => {
  const workspace = await open({ ...ONE, ...RECOVERY });
  const { server } = workspace;
  server.holdAnswer(ROUTES.withdraw);
  await click("[data-proposal-withdraw]");
  await caretIn("Third");
  await userEvent.keyboard("1");
  authorWaits();
  await expect.poll(() => server.isHeld(ROUTES.withdraw)).toBe(true);
  await frames(30);
  expect(sends(workspace, AUTHOR_EDITS)).toBe(0);
  server.release(ROUTES.withdraw);
  await rests(workspace, ["Base", "Second", "Third1"]);
  expect([sends(workspace, ROUTES.withdraw), cards()]).toEqual([1, []]);
});
it("deletes a Chapter between two decisions with a letter after the last one", async () => {
  const workspace = await open(TWO, (server) => { server.deleteChapter = true; });
  const { server } = workspace;
  server.holdAnswer(ROUTES.reject);
  await click(`${other(FIRST_PART)}reject]`);
  await expect.poll(() => server.isHeld(ROUTES.reject)).toBe(true);
  await click(`[data-chapter-menu="${CHAPTER_C}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
  await click(`${other(OTHER_PART)}reject]`);
  await caretIn("Second");
  await userEvent.keyboard("1");
  server.release(ROUTES.reject);
  await rests(workspace, ["Base", "Second1", "Third"]);
  expect([workspace.button(CHAPTER_C), workspace.shown().alert, sends(workspace, ROUTES.reject)]).toEqual([null, undefined, 2]);
});
it("puts no letter after a click in the second paragraph of an accepted text", async () => {
  const workspace = await open(part({ candidate_text: "New\nmore" }));
  await decide(workspace, "accept");
  for (const text of ["z", "{Backspace}", "{Enter}"]) {
    await userEvent.click(element("[data-accepted-part]")!);
    await userEvent.keyboard(text);
  }
  await frames(5);
  expect([shown(), element("[data-proposal-input-refused]")]).toEqual([["Base", "New", "more", "Third"], null]);
  // The author goes on in another paragraph.
  await caretIn("Third");
  await userEvent.keyboard("1");
  await answer(workspace, "accept");
  await rests(workspace, ["Base", "New", "more", "Third1"]);
});
it("shows no handle of the accepted paragraph before the answer", async () => {
  const workspace = await open(part({}));
  await decide(workspace, "accept");
  await userEvent.hover(paragraph("Third"));
  await expect.poll(() => element("[data-paragraph-handle]")).not.toBeNull();
  await userEvent.hover(element("[data-accepted-text]")!);
  await expect.poll(() => element("[data-paragraph-handle]")).toBeNull();
  await userEvent.click(paragraph("New"));
  await userEvent.keyboard("{Meta>}/{/Meta}");
  await frames(5);
  expect(element("[data-paragraph-menu]")).toBeNull();
  await answer(workspace, "accept");
  await expect.poll(() => element("[data-accepted-text]")).toBeNull();
  await userEvent.hover(paragraph("New"));
  await expect.poll(() => element("[data-paragraph-handle]")).not.toBeNull();
});
it("keeps the caret in another paragraph over a 接受 after ⌘Z of one", async () => {
  const workspace = await open(ONE, (server) => { server.undoEdits = true; });
  await decide(workspace, "accept");
  await answer(workspace, "accept");
  await rests(workspace, ["First new.", "Second", "Third"]);
  await undo();
  await rests(workspace, ["Base", "Second", "Third"]);
  await expect.poll(() => cards().length).toBe(1);
  await decide(workspace, "accept");
  await caretIn("Third");
  await answer(workspace, "accept");
  await rests(workspace, ["First new.", "Second", "Third"]);
  await userEvent.keyboard("q");
  await rests(workspace, ["First new.", "Second", "Thirdq"]);
});
it("keeps the caret in a candidate over the open of the Project on a later text", async () => {
  const workspace = await open(ONE, (server) => { suggestOther(server); });
  await expect.poll(() => cards().length).toBe(2);
  const text = () => element(`[data-proposal-operation-id="${THIRD_PART.operation_id}"] .block-proposal-text`)!;
  await userEvent.click(text());
  await userEvent.keyboard("{End}{ArrowLeft}");
  const part = editor();
  workspace.server.editElsewhere(CHAPTER);
  workspace.server.hold(PROPOSAL_READ);
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(() => editor() === part).toBe(false);
  workspace.server.release(PROPOSAL_READ);
  await expect.poll(() => document.activeElement === editor()).toBe(true);
  await userEvent.keyboard("q");
  await expect.poll(() => text().textContent).toBe("Third newq.");
  await expect.poll(workspace.saveState).toBe("saved");
});
it("keeps a letter in the paragraph of a refused 拒绝 in 本地恢复内容", async () => {
  const workspace = await open(ONE, (server) => { reroute(server, ROUTES.reject, async (_before, init) => jsonResponse(
    await rejectionAnswer(String(init?.body), keyOf(init), SESSION, PROPOSAL, { kind: "refused", reason: "not_eligible" }))); });
  await decide(workspace, "reject");
  await caretIn("Base");
  await userEvent.keyboard("1");
  await answer(workspace, "reject");
  await expect.poll(recovered).toContain("Base1");
  await expect.poll(() => [shown().slice(-2), saved(workspace), cards().length, page(workspace)])
    .toEqual([["Second", "Third"], ["Base", "Second", "Third"], 1, READY]);
});

it("does a 接受 with a letter that comes during the save before it", async () => {
  const workspace = await open(ONE);
  const { server } = workspace;
  server.holdAnswer(AUTHOR_EDITS);
  await caretIn("Third");
  await userEvent.keyboard("1");
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  await click("[data-proposal-accept]");
  await userEvent.click(paragraph("Second"));
  await userEvent.keyboard("{End}2");
  await frames(30);
  server.release(AUTHOR_EDITS);
  await rests(workspace, ["First new.", "Second2", "Third1"]);
  expect([sends(workspace, ROUTES.accept), cards()]).toEqual([1, []]);
});
it("takes no letter in another candidate from the press of a decision to its answer", async () => {
  const workspace = await open(ONE, (server) => { suggestOther(server); });
  await expect.poll(() => cards().length).toBe(2);
  const other = `[data-proposal-operation-id="${THIRD_PART.operation_id}"] .block-proposal-text`;
  await decide(workspace, "accept");
  await userEvent.click(element(other)!);
  await userEvent.keyboard("{End}1");
  await frames(5);
  expect(element(other)!.textContent).toBe("Third new.");
  await answer(workspace, "accept");
  await rests(workspace, ["First new.", "Second", "Third"]);
  await expect.poll(() => element(".block-proposal")?.getAttribute("contenteditable")).toBeNull();
  await userEvent.click(element(other)!);
  await userEvent.keyboard("{End}1");
  await expect.poll(() => element(other)!.textContent).toBe("Third new.1");
  await expect.poll(workspace.saveState).toBe("saved");
  expect(recovered()).toBeUndefined();
});
it.each(["accept", "reject"] as const)("names no decided Proposal with a letter in another candidate between the answer of %s and the next read", async (control) => {
  const workspace = await open(ONE, (server) => { suggestOther(server); });
  await expect.poll(() => cards().length).toBe(2);
  const { server } = workspace;
  await decide(workspace, control);
  server.hold(openProposals(CHAPTER));
  server.hold(PROPOSAL_READ);
  await answer(workspace, control);
  const other = `[data-proposal-operation-id="${THIRD_PART.operation_id}"] .block-proposal-text`;
  await expect.poll(async () => {
    await userEvent.click(element(other)!);
    await userEvent.keyboard("{End}1");
    return element(other)!.textContent;
  }).toContain("1");
  await expect.poll(() => server.editRequests.length).toBeGreaterThan(0);
  expect(server.editRequests[0]!.expected_proposal_head_revision_ids).toHaveLength(1);
  server.release(openProposals(CHAPTER));
  server.release(PROPOSAL_READ);
  await expect.poll(workspace.saveState).toBe("saved");
  expect(recovered()).toBeUndefined();
});
it("does the next decision on the later text after a refused one, with the letters after both", async () => {
  const workspace = await open(TWO, refuses);
  const { server } = workspace;
  await decide(workspace, "accept");
  await click(`${other(OTHER_PART)}reject]`);
  await caretIn("Second");
  await userEvent.keyboard("1");
  server.editElsewhere(CHAPTER);
  const part = editor();
  await answer(workspace, "accept");
  await expect.poll(() => sends(workspace, ROUTES.reject)).toBe(1);
  expect(editor() === part).toBe(false);
  await rests(workspace, ["Base", "Second1", "Third~"]);
  expect([cards(), element("[data-local-recovery]")]).toEqual([[FIRST_PART.operation_id], null]);
});
it("opens the Project again after a refused 接受 only on a later text, with the caret in its paragraph", async () => {
  const workspace = await open(ONE, refuses);
  await decide(workspace, "accept");
  await caretIn("Third");
  workspace.server.editElsewhere(CHAPTER);
  const part = editor();
  await answer(workspace, "accept");
  await expect.poll(() => editor() === part).toBe(false);
  await expect.poll(() => page(workspace)).toEqual(READY);
  await userEvent.keyboard("q");
  await expect.poll(() => shown().at(-1)).toBe("Thirdq~");
});
