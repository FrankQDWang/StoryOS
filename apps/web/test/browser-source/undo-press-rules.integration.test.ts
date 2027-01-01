import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { CANDIDATE_INPUT_REFUSED } from "../../src/block-proposal-decoration.ts";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, SWITCH, UNDO } from "./chapter-arrival-harness.ts";
import { ONE, OTHER_PART, ROUTES, cards, click, element, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER } from "./scenario.ts";
import { OLD, RENAME_B, UNCHANGED, body, count, eachFrame, end, heldUndo, redo, rename, rests, seen, serverText, start, undo } from "./undo-decision-page.ts";
import { ACTS, START, open as openPairs, operation, press, settles } from "./undo-pairs-page.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// docs/design/ui-standards.md, "Proposal": where the caret is during an Author Undo, and which input and which press it takes.
useDecisionPage();

const REMOVED = { ...ONE, operations: [{ ...OTHER_PART, operation_kind: "removal", candidate_text: "" }] };
/** The paragraph and the offset of the caret that the author sees. */
const caret = () => {
  const { anchorNode: node, anchorOffset: offset } = document.getSelection()!;
  const block = (node instanceof Element ? node : node?.parentElement)?.closest("p, h1");
  return [block?.textContent, offset];
};
const refusals = () => [...document.querySelectorAll("[data-proposal-input-refused]")].map((item) => item.textContent);
/** The place of the paragraph with the caret in the text. */
const caretAt = () => {
  const { anchorNode: node } = document.getSelection()!;
  const block = (node instanceof Element ? node : node?.parentElement)?.closest("p, h1");
  return [...document.querySelectorAll("[data-manuscript-editor] > :is(p, h1)")].indexOf(block!);
};
/** Accepts the removal of the second paragraph, and holds its Author Undo. */
async function returned() {
  const workspace = await start(REMOVED);
  await click("[data-proposal-accept]");
  await expect.poll(() => [cards(), body(workspace)]).toEqual([[], "Base\nThird"]);
  await rests(workspace);
  await end(1);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  expect(seen(workspace)).toEqual([OLD, [OTHER_PART.operation_id]]);
  return workspace;
}
const lands = async (workspace: Workspace) => {
  workspace.server.release(UNDO);
  await rests(workspace);
  await frames(5);
};

it.each<[string, () => Promise<unknown>]>([
  ["a letter", () => userEvent.keyboard("x")],
  ["Enter", () => userEvent.keyboard("{Enter}")],
  ["Backspace", () => userEvent.keyboard("{Backspace}")],
  ["a letter after a click on the paragraph", async () => {
    await applyTrustedInput({ operation: "pointer_down", selector: "[data-accepted-part]" });
    await applyTrustedInput({ operation: "pointer_up" });
    await userEvent.keyboard("x");
  }],
])("refuses %s at a paragraph that comes back, with the sentence of its card", async (_name, input) => {
  const workspace = await returned();
  const edits = count(workspace, AUTHOR_EDITS);
  await input();
  await expect.poll(refusals).toEqual([CANDIDATE_INPUT_REFUSED]);
  await lands(workspace);
  expect([body(workspace), serverText(workspace), count(workspace, AUTHOR_EDITS)]).toEqual([OLD, OLD, edits]);
});

it("joins no paragraph over the one that comes back", async () => {
  const workspace = await returned();
  // The first Backspace takes the indent of the paragraph away, and the second one joins it.
  await applyTrustedInput({ operation: "click_block_start", block: 2, key: "backspace" });
  expect(refusals()).toEqual([]);
  await userEvent.keyboard("{Backspace}");
  await expect.poll(refusals).toEqual([CANDIDATE_INPUT_REFUSED]);
  await lands(workspace);
  expect([body(workspace), serverText(workspace)]).toEqual([OLD, OLD]);
});

it.each<[string, object, string]>([
  ["a paragraph of the document", ONE, "Base"], ["a paragraph that comes back", REMOVED, "Second"],
])("brings %s into view at the press of ⌘Z", async (_name, fields, text) => {
  const workspace = await start(fields);
  await click("[data-proposal-accept]");
  await expect.poll(cards).toEqual([]);
  await rests(workspace);
  workspace.server.hold(UNDO);
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  await undo();
  await heldUndo(workspace);
  const shown = scroll.mock.contexts.map((block) => (block as HTMLElement).innerText);
  scroll.mockRestore();
  expect(shown).toContain(text);
});

it("puts the caret into the paragraph that came back at the answer, with no scroll", async () => {
  const workspace = await returned();
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  await lands(workspace);
  const scrolled = scroll.mock.calls.length;
  scroll.mockRestore();
  expect([caret(), scrolled]).toEqual([["Second", 6], 0]);
});

it("takes a letter in the paragraph that the author clicked during the Undo, and keeps the caret there", async () => {
  const workspace = await returned();
  await end(2);
  await userEvent.keyboard("q");
  expect(body(workspace)).toBe(`${OLD}q`);
  await lands(workspace);
  await userEvent.keyboard("r");
  await rests(workspace);
  expect([body(workspace), refusals()]).toEqual([`${OLD}qr`, []]);
});

it("keeps the caret in the paragraph when ⌘Z comes before the answer of the 接受", async () => {
  const workspace = await start();
  await end(2);
  workspace.server.holdAnswer(ROUTES.accept);
  await click("[data-proposal-accept]");
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
  await undo();
  await frames(3);
  const kinds = eachFrame(caretAt);
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => count(workspace, UNDO)).toBe(1);
  await lands(workspace);
  await userEvent.keyboard("x");
  await expect.poll(refusals).toEqual([CANDIDATE_INPUT_REFUSED]);
  expect([caret(), body(workspace), kinds()]).toEqual([["Base", 4], OLD, [0]]);
});

it("ends with the caret and the view at the change of the last ⌘Z", async () => {
  const workspace = await openPairs();
  for (const at of [0, 1]) await press(at, "accept");
  await settles(workspace);
  await end(7);
  workspace.server.hold(UNDO);
  await undo();
  await undo();
  await frames(3);
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  workspace.server.release(UNDO);
  await settles(workspace);
  const scrolled = scroll.mock.calls.length;
  scroll.mockRestore();
  expect([caret(), body(workspace), scrolled]).toEqual([["Base", 4], START, 0]);
});

it("shows the cards of two paragraphs that come back in the order of the text", async () => {
  const workspace = await openPairs();
  for (const at of [2, 3]) await press(at, "accept");
  await settles(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await undo();
  const parts = [0, 1, 2, 3, 4, 5].map(operation);
  expect(seen(workspace)).toEqual([START, parts]);
  workspace.server.release(UNDO);
  await settles(workspace);
  expect(seen(workspace)).toEqual([START, parts]);
});

it("takes a letter in a candidate while a decision on another change of its Proposal runs", async () => {
  const workspace = await openPairs();
  await click(`[data-proposal-operation-id="${operation(0)}"] .block-proposal-text`);
  // The click puts the caret at the end. The End key of macOS scrolls the text, so the next press can miss its button.
  workspace.server.holdAnswer(ROUTES.accept);
  await press(1, "accept");
  await userEvent.keyboard("y");
  expect([element(`[data-proposal-operation-id="${operation(0)}"] .block-proposal-text`)!.textContent, refusals()]).toEqual(["Base new.y", []]);
  workspace.server.release(ROUTES.accept);
  await settles(workspace);
  expect(element(`[data-proposal-operation-id="${operation(0)}"] .block-proposal-text`)!.textContent).toBe("Base new.y");
});

it("takes a letter in a candidate during the Undo of a rename", async () => {
  const workspace = await openPairs();
  await rename();
  await settles(workspace);
  await click(`[data-proposal-operation-id="${operation(0)}"] .block-proposal-text`);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await userEvent.keyboard("{End}y");
  expect([element(`[data-proposal-operation-id="${operation(0)}"] .block-proposal-text`)!.textContent, refusals()]).toEqual(["Base new.y", []]);
  await lands(workspace);
  await settles(workspace);
  expect(element(`[data-proposal-operation-id="${operation(0)}"] .block-proposal-text`)!.textContent).toBe("Base new.y");
});

it("takes no letter from the Undo of the delete of the open Chapter to its answer, and loses no press", async () => {
  const workspace = await openPairs();
  await ACTS.rename!.does(0, workspace);
  await settles(workspace);
  await ACTS["delete of the open Chapter"]!.does(0, workspace);
  await settles(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await userEvent.keyboard("x");
  await undo();
  workspace.server.release(UNDO);
  await settles(workspace);
  expect([seen(workspace)[0], withoutNumber(workspace.button(CHAPTER_B).textContent), count(workspace, UNDO), document.querySelector("[data-local-recovery]")])
    .toEqual([START, "Chapter B", 2, null]);
});

it("ends a press that waits for an arriving Chapter when the author types after it", async () => {
  const workspace = await start();
  await rename();
  await rests(workspace);
  await workspace.copy(CHAPTER_B);
  workspace.server.hold(SWITCH);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.shown()).toMatchObject({ title: "Chapter B!", editable: true });
  await undo();
  await workspace.typeAtEnd("q");
  await expect.poll(() => workspace.shown().alert).toBe(UNCHANGED);
  workspace.server.release(SWITCH);
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.server.texts[CHAPTER_B]!.body])
    .toEqual(["Chapter B!", false, "Betaq"]);
  await frames(10);
  expect([count(workspace, UNDO), count(workspace, RENAME_B)]).toEqual([0, 1]);
});

it("takes an Enter in an arriving Chapter back after the arrival", async () => {
  const workspace = await start();
  await workspace.copy(CHAPTER_B);
  workspace.server.hold(SWITCH);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.shown()).toMatchObject({ title: "Chapter B", editable: true });
  await workspace.typeAtEnd("");
  await userEvent.keyboard("{Enter}");
  const text = body(workspace);
  await undo();
  workspace.server.release(SWITCH);
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.server.texts[CHAPTER_B]!.body, workspace.saveState()])
    .toEqual(["Chapter B", false, "Beta", "saved"]);
  expect([text === "Beta", body(workspace), workspace.shown().alert]).toEqual([false, "Beta", undefined]);
});

it("saves the next letter after ⇧⌘Z takes a ⌘Z away that waits for a save", async () => {
  const workspace = await openPairs();
  await ACTS["接受 of a change"]!.does(0, workspace);
  await settles(workspace);
  const { server } = workspace;
  server.hold(AUTHOR_EDITS);
  await ACTS.letter!.does(0, workspace);
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  for (const press of [undo, undo, redo]) await press();
  server.release(AUTHOR_EDITS);
  await settles(workspace);
  await ACTS.letter!.does(1, workspace);
  await expect.poll(() => [workspace.saveState(), server.texts[CHAPTER]!.body.split("\n").at(-1), count(workspace, UNDO)]).toEqual(["saved", "Eighthx", 0]);
});
