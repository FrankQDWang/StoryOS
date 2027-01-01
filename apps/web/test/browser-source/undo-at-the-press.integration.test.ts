import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { CANDIDATE_INPUT_REFUSED } from "../../src/block-proposal-decoration.ts";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, CHAPTER_B, PROPOSAL, SWITCH, UNDO } from "./chapter-arrival-harness.ts";
import { acceptanceAnswer } from "./decision-answer-fixture.ts";
import { answer, cards, click, decide, element, FIRST_PART, keyOf, ONE, open, OTHER_PART, page, READY, reroute, ROUTES, SECOND, sends,
  SESSION, suggestOther, THIRD_PART, TWO, useDecisionPage, type Server, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { deletesC, eachFrame, redo, REMOVE, RENAME_B, rename, undo } from "./undo-decision-page.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// Issue 2664: ⌘Z decides at the press what it takes back, and each act of the author after the press stays.
useDecisionPage();
const shown = () => [...document.querySelectorAll<HTMLElement>("[data-manuscript-editor] > p")]
  .filter((item) => item.getClientRects().length > 0).map((item) => item.innerText.trim())
  .filter((item) => item !== "");
const paragraph = (word: string) => [...document.querySelectorAll<HTMLElement>("[data-manuscript-editor] > p")]
  .find((item) => item.innerText.startsWith(word))!;
const caretIn = async (word: string) => { await userEvent.click(paragraph(word)); await userEvent.keyboard("{End}"); };
const saved = ({ server }: Workspace) => server.texts[CHAPTER]!.body.split("\n").filter((text) => text !== "");
const rests = async (workspace: Workspace, text: readonly string[], open: readonly string[]) => {
  await expect.poll(() => [shown(), saved(workspace), cards(), page(workspace)]).toEqual([text, text, open, READY]);
  expect(element("[data-local-recovery]")).toBeNull();
};
const ID = [FIRST_PART.operation_id];
const names = ({ server }: Workspace, ...of: string[]) => server.requests.filter((name) => of.includes(name));
const start = (fields: object = ONE, prepare: (server: Server) => void = () => {}) => open(fields, (server) => { server.undoEdits = true; prepare(server); });
const accepts = async (workspace: Workspace) => {
  await click("[data-proposal-accept]");
  await expect.poll(() => [document.querySelector("[data-accepted-text]"), page(workspace), sends(workspace, ROUTES.accept)]).toEqual([null, READY, 1]);
};

const holdsUndo = async (workspace: Workspace) => {
  workspace.server.hold(UNDO);
  await undo();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
};
/** Types `letters` at the end of the paragraph that starts with `word`. */
const types = async (word: string, letters: string) => { await caretIn(word); await userEvent.keyboard(letters); };

it("takes the letter after a 接受 that waits back at once, and then the 接受", async () => {
  const workspace = await start();
  await decide(workspace, "accept");
  await types("Third", "1");
  await undo();
  expect(shown()).toEqual(["First new.", "Second", "Third"]);
  await undo();
  expect([shown(), cards()]).toEqual([["Base", "Second", "Third"], ID]);
  const seen = eachFrame(() => [shown(), cards()]);
  await answer(workspace, "accept");
  await rests(workspace, ["Base", "Second", "Third"], ID);
  expect(seen()).toEqual([[["Base", "Second", "Third"], ID]]);
  expect(names(workspace, ROUTES.accept, UNDO, AUTHOR_EDITS)).toEqual([ROUTES.accept, UNDO]);
});

it("types in another paragraph while the Undo of a 接受 waits", async () => {
  const workspace = await start();
  await accepts(workspace);
  workspace.server.hold(UNDO);
  await undo();
  expect([shown(), cards()]).toEqual([["Base", "Second", "Third"], ID]);
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await types("Third", "1");
  await frames(20);
  expect([shown(), sends(workspace, AUTHOR_EDITS)]).toEqual([["Base", "Second", "Third1"], 0]);
  const seen = eachFrame(() => [shown(), cards()]);
  workspace.server.release(UNDO);
  await rests(workspace, ["Base", "Second", "Third1"], ID);
  expect(seen()).toEqual([[["Base", "Second", "Third1"], ID]]);
  expect(names(workspace, UNDO, AUTHOR_EDITS)).toEqual([UNDO, AUTHOR_EDITS]);
  await undo();
  await rests(workspace, ["Base", "Second", "Third"], ID);
});

it("ends the Undo of a 接受 that is refused, with no change on the page, and keeps a later letter", async () => {
  const workspace = await start(ONE, (server) => { reroute(server, ROUTES.accept, async (_before, init) => jsonResponse(
    await acceptanceAnswer(String(init?.body), keyOf(init), SESSION, PROPOSAL, { kind: "refused", reason: "not_eligible" }))); });
  await decide(workspace, "accept");
  await undo();
  await types("Third", "1");
  const seen = eachFrame(() => [shown(), cards()]);
  await answer(workspace, "accept");
  await rests(workspace, ["Base", "Second", "Third1"], ID);
  expect(seen()).toEqual([[["Base", "Second", "Third1"], ID]]);
  expect(sends(workspace, UNDO)).toBe(0);
});

it.each(["a replacement", "two paragraphs", "a removal"])("shows the Undo of %s at the press, with a letter during it", async (kind) => {
  const workspace = await start({ manuscript_block_id: SECOND, operations: [{ ...FIRST_PART, manuscript_block_id: SECOND, candidate_text: "New",
    ...kind === "two paragraphs" ? { candidate_text: "New\nmore" } : kind === "a removal" ? { operation_kind: "removal", candidate_text: "", explanation: "Long." } : {} }] });
  await accepts(workspace);
  await holdsUndo(workspace);
  expect([shown(), cards()]).toEqual([["Base", "Second", "Third"], ID]);
  await types("Base", "1");
  const seen = eachFrame(() => [shown(), cards()]);
  workspace.server.release(UNDO);
  await rests(workspace, ["Base1", "Second", "Third"], ID);
  expect(seen()).toEqual([[["Base1", "Second", "Third"], ID]]);
});

it("takes two decisions back in two presses, with the first one still on its way", async () => {
  const workspace = await start({ ...TWO, bundle_policy: "independent" });
  await decide(workspace, "accept");
  await click(`.block-proposal[data-proposal-operation-id="${OTHER_PART.operation_id}"] [data-proposal-accept]`);
  await expect.poll(cards).toEqual([]);
  const both = shown();
  await undo();
  await undo();
  expect([shown(), cards().length]).toEqual([["Base", "Second", "Third"], 2]);
  expect(both).not.toEqual(shown());
  await answer(workspace, "accept");
  await rests(workspace, ["Base", "Second", "Third"], [FIRST_PART.operation_id, OTHER_PART.operation_id]);
  expect(names(workspace, ROUTES.accept, UNDO)).toEqual([ROUTES.accept, ROUTES.accept, UNDO, UNDO]);
});

it("takes a ⌘Z that waits away with ⇧⌘Z", async () => {
  const workspace = await start();
  await decide(workspace, "accept");
  await undo();
  await redo();
  expect([shown(), cards()]).toEqual([["First new.", "Second", "Third"], []]);
  await answer(workspace, "accept");
  await rests(workspace, ["First new.", "Second", "Third"], []);
  expect(sends(workspace, UNDO)).toBe(0);
});

it.each(["no act", "a letter"])("goes on below a 拒绝 whose card does not come back only when no act came after the press: %s", async (later) => {
  const workspace = await start();
  await types("Third", "1");
  await rests(workspace, ["Base", "Second", "Third1"], ID);
  await click("[data-proposal-reject]");
  await rests(workspace, ["Base", "Second", "Third1"], []);
  workspace.server.reserved = true;
  await holdsUndo(workspace);
  if (later === "a letter") await types("Second", "2");
  workspace.server.release(UNDO);
  await rests(workspace, later === "a letter" ? ["Base", "Second2", "Third1"] : ["Base", "Second", "Third"], []);
});

it.each(["a letter after it", "nothing after it"])("takes a letter in a candidate back after the Undo of its 接受, with %s", async (later) => {
  const workspace = await start();
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}y");
  await rests(workspace, ["Base", "Second", "Third"], ID);
  await expect.poll(() => document.querySelector("[data-proposal-accept]:not(:disabled)")).not.toBeNull();
  await accepts(workspace);
  expect(shown()[0]).toBe("First new.y");
  workspace.server.hold(UNDO);
  await undo();
  await undo();
  const third = later === "a letter after it" ? "Third1" : "Third";
  if (third === "Third1") await types("Third", "1");
  workspace.server.release(UNDO);
  await rests(workspace, ["Base", "Second", third], ID);
  await expect.poll(() => element(".block-proposal-text")!.textContent).toBe("First new.");
  await rests(workspace, ["Base", "Second", third], ID);
  await undo();
  await rests(workspace, ["Base", "Second", "Third"], ID);
});

it.each(["a later letter", "nothing"])("reaches the decision below a candidate step, with %s after its press", async (later) => {
  const workspace = await start({ ...TWO, bundle_policy: "independent" });
  const two = OTHER_PART.operation_id;
  await accepts(workspace);
  await expect.poll(cards).toEqual([two]);
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}y");
  await expect.poll(() => [element(".block-proposal-text")!.textContent!.endsWith("y"), page(workspace)]).toEqual([true, READY]);
  await expect.poll(() => document.querySelector("[data-proposal-accept]:not(:disabled)")).not.toBeNull();
  await click("[data-proposal-accept]");
  await expect.poll(() => [cards(), page(workspace), document.querySelector("[data-accepted-text]")]).toEqual([[], READY, null]);
  workspace.server.hold(UNDO);
  await undo();
  await undo();
  const third = later === "nothing" ? "Third" : "Third1";
  if (later !== "nothing") await types("Third", "1");
  workspace.server.release(UNDO);
  await expect.poll(() => [element(".block-proposal-text")?.textContent?.endsWith("y"), page(workspace), shown().at(-1)]).toEqual([false, READY, third]);
  if (later !== "nothing") await undo();
  await expect.poll(() => [shown().at(-1), page(workspace)]).toEqual(["Third", READY]);
  await undo();
  await frames(30);
  expect([shown(), workspace.shown().alert, sentencesNow()]).toEqual([["Base", "Second", "Third"], undefined, []]);
});
const sentencesNow = () => [...document.querySelectorAll("[data-proposal-decision]")].map((item) => item.textContent).filter((item) => item !== "");

it("keeps an open composition while the Undo of a 接受 lands", async () => {
  const workspace = await start();
  await accepts(workspace);
  await holdsUndo(workspace);
  await caretIn("Third");
  await applyImeComposition({ text: "zhong", selectionStart: 5, selectionEnd: 5 });
  workspace.server.release(UNDO);
  await frames(20);
  expect(shown()).toEqual(["Base", "Second", "Thirdzhong"]);
  await applyTrustedInput({ operation: "insert_text", text: "中" });
  await rests(workspace, ["Base", "Second", "Third中"], ID);
});

// The second ⌘Z has no act, so ⇧⌘Z does the first one again.
it.each([["⌘Z", 1, 0, "Beta"], ["⌘Z ⌘Z ⇧⌘Z", 2, 1, "Betab"], ["⌘Z ⇧⌘Z", 1, 1, "Betab"]])("does %s of the time of a switch in the Chapter at its end", async (_name, undos, redos, text) => {
  const workspace = await start();
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.shown().title, page(workspace)]).toEqual(["Chapter B", READY]);
  await applyTrustedInput({ operation: "click_block_end", block: 0 });
  await userEvent.keyboard("b");
  await expect.poll(() => [shown(), page(workspace)]).toEqual([["Betab"], READY]);
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => [workspace.shown().title, page(workspace)]).toEqual(["Chapter A", READY]);
  workspace.server.hold(SWITCH);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
  for (let count = 0; count < undos; count += 1) await undo();
  for (let count = 0; count < redos; count += 1) await redo();
  workspace.server.release(SWITCH);
  await expect.poll(() => [workspace.shown().title, shown(), page(workspace)]).toEqual(["Chapter B", [text], READY]);
});

it("puts the 接受 back in one frame when another tab was first, and keeps a later letter", async () => {
  const workspace = await start();
  await accepts(workspace);
  await holdsUndo(workspace);
  await types("Third", "1");
  workspace.server.act("plain", () => undefined);
  const seen = eachFrame(() => [shown(), cards()]);
  workspace.server.release(UNDO);
  await rests(workspace, ["First new.", "Second", "Third1"], []);
  expect(seen()).toEqual([[["Base", "Second", "Third1"], ID], [["First new.", "Second", "Third1"], []]]);
});

it("ends the Undo when another tab changed the text, and keeps a later letter", async () => {
  const workspace = await start();
  await accepts(workspace);
  await holdsUndo(workspace);
  await types("Second", "1");
  workspace.server.editElsewhere(CHAPTER);
  workspace.server.act("plain", () => undefined);
  workspace.server.release(UNDO);
  await rests(workspace, ["First new.", "Second1", "Third~"], []);
});

it("takes the letter in a candidate back at the second press directly after the answer of the Undo of its 拒绝", async () => {
  const workspace = await start();
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}y");
  await rests(workspace, ["Base", "Second", "Third"], ID);
  await expect.poll(() => document.querySelector("[data-proposal-reject]:not(:disabled)")).not.toBeNull();
  await click("[data-proposal-reject]");
  await rests(workspace, ["Base", "Second", "Third"], []);
  await undo();
  await expect.poll(() => sends(workspace, UNDO)).toBe(1);
  await expect.poll(cards).toEqual(ID);
  await undo();
  await rests(workspace, ["Base", "Second", "Third"], ID);
  await expect.poll(() => element(".block-proposal-text")!.textContent).toBe("First new.");
});

it("sends a decision on another card after the Undo, with the card that came back disabled until its read", async () => {
  const workspace = await start({ ...TWO, bundle_policy: "independent" });
  const [first, second] = [FIRST_PART, OTHER_PART].map(({ operation_id: id }) => `.block-proposal[data-proposal-operation-id="${id}"] [data-proposal-accept]`);
  await accepts(workspace);
  await expect.poll(cards).toEqual([OTHER_PART.operation_id]);
  await holdsUndo(workspace);
  expect([first!, second!].map((button) => document.querySelector<HTMLButtonElement>(button)!.disabled)).toEqual([true, false]);
  await click(second!);
  await expect.poll(cards).toEqual(ID);
  workspace.server.release(UNDO);
  await expect.poll(() => [names(workspace, ROUTES.accept, UNDO), cards(), page(workspace)])
    .toEqual([[ROUTES.accept, UNDO, ROUTES.accept], ID, READY]);
  await expect.poll(() => document.querySelector<HTMLButtonElement>(first!)!.disabled).toBe(false);
});

it("does a command of the tree after a ⌘Z that waits", async () => {
  const workspace = await start(ONE, (server) => { server.deleteChapter = true; });
  await accepts(workspace);
  await holdsUndo(workspace);
  await deletesC();
  workspace.server.release(UNDO);
  await rests(workspace, ["Base", "Second", "Third"], ID);
  await expect.poll(() => names(workspace, UNDO, REMOVE)).toEqual([UNDO, REMOVE]);
});

it("keeps the last title when the author renames a Chapter again during the Undo of its rename", async () => {
  const workspace = await start();
  await rename();
  await expect.poll(() => [withoutNumber(workspace.button(CHAPTER_B).textContent), workspace.server.answered.includes(RENAME_B)]).toEqual(["Chapter B!", true]);
  await holdsUndo(workspace);
  await rename("{ArrowRight}?");
  workspace.server.release(UNDO);
  await expect.poll(() => names(workspace, UNDO, RENAME_B)).toEqual([RENAME_B, UNDO, RENAME_B]);
  await expect.poll(() => workspace.server.answered.filter((name) => name === RENAME_B).length).toBe(2);
  expect([withoutNumber(workspace.button(CHAPTER_B).textContent), workspace.shown().alert]).toEqual(["Chapter B?", undefined]);
});

it("tells at the press that a step cannot go back in a paragraph with an open card", async () => {
  const workspace = await start();
  await types("Third", "1");
  await rests(workspace, ["Base", "Second", "Third1"], ID);
  suggestOther(workspace.server);
  await click("[data-proposal-reject]");
  await expect.poll(cards).toEqual([THIRD_PART.operation_id]);
  await undo();
  await undo();
  await expect.poll(() => document.querySelector("[data-manuscript-editor]")!.textContent).toContain(CANDIDATE_INPUT_REFUSED);
  await frames(20);
  expect([saved(workspace), cards()]).toEqual([["Base", "Second", "Third1"], [...ID, THIRD_PART.operation_id]]);
});
