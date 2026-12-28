import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { NOT_SAVED_SENTENCE } from "../../src/manuscript-readable-export.tsx";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, PROPOSAL, RETURN_C, SWITCH, UNDO, openProposals, seedRun } from "./chapter-arrival-harness.ts";
import { THIRD_PART, TWO, cards, click, suggestOther, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { NEW, OLD, P2, PART, REMOVE, RENAME_B, RESTS, SECOND_CARD, TWO_PARTS, UNCHANGED, answers, body, buttons, count, decided, deletesC, eachFrame, end, letter,
  nextUndo, noCardOnce, page, pressed, redo, rename, rests, seen, serverText, start, undo } from "./undo-decision-page.ts";

// Issue 2659, part 2: a press that shows stays until the Server did it, or it goes back with one sentence that stays. What
// waits for the presses goes on after the last one.
useDecisionPage();

const UNDOING = "正在撤销…";
const EXPORT = `POST ${P}/manuscript/exports`;
const REVERSAL = { ...undoFixture, receipt: { ...undoFixture.receipt, result: "proposal_revised", author_action_sequence: "9",
  authoritative_commit_ids: [], authoritative_revision_ids: [], proposal_revision_ids: ["018f0000-0000-7001-8000-000000000472"] },
effect: { kind: "reversal_required", proposal_id: "018f0000-0000-7001-8000-000000000471",
  proposal_revision_id: "018f0000-0000-7001-8000-000000000472", author_action_sequence: "9", source_sequence: "2" } };
const PROBLEM = { schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "No." };
/** Opens Chapter B from its copy, so the editor of Chapter A closes before the switch. */
async function arrives(workspace: Workspace) {
  await workspace.copy(CHAPTER_B);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
}
/** Gives the text of the Server at each export. */
function exports(workspace: Workspace) {
  const texts: string[] = [];
  workspace.server.routes.set(EXPORT, () => {
    texts.push(serverText(workspace));
    return jsonResponse(PROBLEM, 404);
  });
  return texts;
}
const startExport = async () => {
  await click("[data-export-entry]");
  await click("[data-export-start]");
};
const early = (workspace: Workspace) => letter(workspace, "p");
const inB = ["Chapter B", false, true, undefined];
const arrived = (workspace: Workspace) => expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable,
  workspace.shown().alert]).toEqual(inB);

it.each<[string, (workspace: Workspace) => Promise<unknown>, string]>([
  ["a rename", () => rename(), RENAME_B],
  ["a switch with no editor of the Chapter", arrives, SWITCH],
])("does a press that goes on below a card that cannot come back, and the press after it, before %s", async (_name, act, request) => {
  const workspace = await decided(["reject", "reject"], "", undefined, 2, early);
  const from = workspace.server.answered.length;
  await pressed(workspace, 2);
  await act(workspace);
  noCardOnce(workspace.server);
  workspace.server.release(UNDO);
  const names = [UNDO, AUTHOR_EDITS, request];
  await expect.poll(() => workspace.server.answered.slice(from).filter((name) => names.includes(name)))
    .toEqual([UNDO, UNDO, AUTHOR_EDITS, request]);
  if (request === SWITCH) await arrived(workspace);
  else await expect.poll(() => page(workspace)).toEqual(RESTS(OLD, PART));
  expect(serverText(workspace)).toBe(OLD);
});

it("ends a press whose change is not the one that showed, and takes no later rename back", async () => {
  // The page has no record of the act from before its load.
  const workspace = await decided(["reject", "reject"], "", (server) => { server.act("plain"); });
  await pressed(workspace, 2);
  await rename();
  noCardOnce(workspace.server);
  workspace.server.release(UNDO);
  await expect.poll(() => answers(workspace, [UNDO, RENAME_B])).toEqual([UNDO, UNDO, RENAME_B]);
  await expect.poll(() => page(workspace)).toEqual([...RESTS(OLD, PART).slice(0, -1), UNCHANGED]);
  await frames(10);
  expect([workspace.button(CHAPTER_B).textContent, count(workspace, UNDO), workspace.shown().alert]).toEqual(["Chapter B!", 2, UNCHANGED]);
});

it.each([["does nothing", "nothing is there before it", undefined], ["ends", "a candidate has a letter and its deletion", UNCHANGED]])(
  "%s with a press that goes on when %s, and then sends the rename", async (_name, before, alert) => {
  const workspace = await start({ ...TWO, bundle_policy: "independent" });
  if (alert !== undefined) {
    await click(`[data-proposal-operation-id="${SECOND_CARD[0]!}"] .block-proposal-text`);
    for (const key of ["{End}y", "{Backspace}"]) {
      const edits = answers(workspace, [AUTHOR_EDITS]).length;
      await userEvent.keyboard(key);
      await expect.poll(() => [answers(workspace, [AUTHOR_EDITS]).length, workspace.saveState()]).toEqual([edits + 1, "saved"]);
    }
  }
  await click("[data-proposal-reject]");
  await expect.poll(() => [cards(), workspace.shown().editable]).toEqual([SECOND_CARD, true]);
  await pressed(workspace, 1);
  await rename();
  noCardOnce(workspace.server);
  workspace.server.release(UNDO);
  await expect.poll(() => [before, ...page(workspace), answers(workspace, [UNDO, RENAME_B])])
    .toEqual([before, ...RESTS(OLD, SECOND_CARD).slice(0, -1), alert, [UNDO, RENAME_B]]);
});

it("shows the change before a card that cannot come back in the frame of the answer", async () => {
  const workspace = await decided(["reject", "reject"], "p");
  await pressed(workspace, 2);
  const kinds = eachFrame(() => [...seen(workspace), workspace.shown().alert ?? null]);
  await frames(2);
  noCardOnce(workspace.server);
  workspace.server.release(UNDO);
  await expect.poll(() => page(workspace)).toEqual(RESTS(OLD, PART));
  await frames(5);
  expect([kinds(), count(workspace, UNDO)]).toEqual([[[OLD, SECOND_CARD, null], [OLD, PART, null]], 2]);
});

it("exports after a press that goes on below a card that cannot come back", async () => {
  const workspace = await decided(["accept", "reject"]);
  const texts = exports(workspace);
  await pressed(workspace, 1);
  await startExport();
  noCardOnce(workspace.server);
  await nextUndo(workspace);
  await frames(10);
  expect(texts).toEqual([]);
  workspace.server.release(UNDO);
  await expect.poll(() => texts[0]).toBe(OLD);
  expect(count(workspace, UNDO)).toBe(2);
});

it("keeps the last press while the save of the letter before it has no answer, also after a redo", async () => {
  const workspace = await decided(["reject", "reject"], async (now) => {
    await letter(now, "p");
    for (const [press, text] of [[undo, OLD], [redo, `${OLD}p`]] as const) {
      await press();
      await expect.poll(() => serverText(now)).toBe(text);
      await rests(now);
    }
  });
  const from = workspace.server.answered.length;
  await pressed(workspace, 3);
  await rename();
  const kinds = eachFrame(() => [...seen(workspace), workspace.footer()]);
  await frames(2);
  const list = openProposals(CHAPTER);
  const reads = answers(workspace, [list]).length;
  workspace.server.hold(AUTHOR_EDITS);
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.server.isHeld(AUTHOR_EDITS), answers(workspace, [list]).length > reads]).toEqual([true, true]);
  await frames(10);
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => workspace.server.answered.slice(from).filter((name) => [UNDO, AUTHOR_EDITS, RENAME_B].includes(name)))
    .toEqual([UNDO, AUTHOR_EDITS, UNDO, RENAME_B]);
  await expect.poll(() => page(workspace)).toEqual(RESTS(OLD, TWO_PARTS));
  expect(kinds()).toEqual([[OLD, TWO_PARTS, ""]]);
});

it("sends a rename after the save of a letter that is the last press", async () => {
  const workspace = await start();
  await early(workspace);
  await click("[data-proposal-reject]");
  await expect.poll(cards).toEqual([]);
  await rests(workspace);
  const from = workspace.server.answered.length;
  await pressed(workspace, 2);
  await rename();
  workspace.server.hold(AUTHOR_EDITS);
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  await frames(10);
  expect(count(workspace, RENAME_B)).toBe(0);
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => workspace.server.answered.slice(from).filter((name) => [UNDO, AUTHOR_EDITS, RENAME_B].includes(name)))
    .toEqual([UNDO, AUTHOR_EDITS, RENAME_B]);
  await expect.poll(() => page(workspace)).toEqual(RESTS(OLD, PART));
  // The next press takes the rename back.
  await undo();
  await expect.poll(() => [workspace.button(CHAPTER_B).textContent, ...page(workspace)]).toEqual(["Chapter B", ...RESTS(OLD, PART)]);
});

it("keeps the presses that show at input in an arriving Chapter", async () => {
  const workspace = await decided(["accept", "accept"]);
  const from = workspace.server.answered.length;
  await pressed(workspace, 2);
  await arrives(workspace);
  await workspace.typeAtEnd("q");
  workspace.server.release(UNDO);
  await expect.poll(() => count(workspace, SWITCH)).toBe(1);
  await arrived(workspace);
  await expect.poll(() => [body(workspace), workspace.server.texts[CHAPTER_B]!.body, serverText(workspace)]).toEqual(["Betaq", "Betaq", OLD]);
  expect(workspace.server.answered.slice(from).filter((name) => [UNDO, SWITCH].includes(name))).toEqual([UNDO, UNDO, SWITCH]);
});

it("takes a letter and its deletion back at the paragraph of the card of the second press", async () => {
  const text = "Base\nSecond";
  const workspace = await decided(["reject", "reject"], async (now) => {
    await letter(now, "l", 0);
    await letter(now, "{Backspace}", 0);
  }, ({ texts }) => {
    texts[CHAPTER] = { ...texts[CHAPTER]!, body: text, blocks: texts[CHAPTER]!.blocks!.slice(0, 2) };
  });
  await pressed(workspace, 2);
  expect(seen(workspace)).toEqual([text, TWO_PARTS]);
  workspace.server.release(UNDO);
  await expect.poll(() => page(workspace)).toEqual(RESTS(text, TWO_PARTS));
  expect(count(workspace, UNDO)).toBe(2);
});

it("tells that a later press did nothing when the Server gives a reversal for the first one", async () => {
  const workspace = await decided(["reject", "reject"]);
  await pressed(workspace, 2);
  Object.assign(workspace.server, { undo: true, undoAnswer: REVERSAL });
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.shown().alert, workspace.footer(), workspace.shown().editable, cards()])
    .toEqual([UNCHANGED, "", true, []]);
  await frames(10);
  expect([workspace.shown().alert, count(workspace, UNDO)]).toEqual([UNCHANGED, 1]);
});

it("ends the later press when the full disk does not take the text of a press, and then saves that text", async () => {
  const workspace = await decided(["accept", "accept"], "p");
  await pressed(workspace, 3);
  const put = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(() => { throw new DOMException("Full", "UnknownError"); });
  workspace.server.release(UNDO);
  await expect.poll(() => put.mock.calls.length).toBeGreaterThan(0);
  put.mockRestore();
  // The text of the page is the one of the first 接受 with no letter, and not the text that the last press showed.
  await expect.poll(() => page(workspace)).toEqual(RESTS(NEW, TWO_PARTS.slice(1)));
  expect(count(workspace, UNDO)).toBe(1);
});

it("keeps the sentence of a press that a rename ended at the answers of the presses before it", async () => {
  // The page does not know the act from before its load, so the third press does not show.
  const workspace = await decided(["reject", "reject"], "", (server) => { server.act("plain"); });
  await pressed(workspace, 3);
  expect(workspace.footer()).toBe(UNDOING);
  await rename();
  await expect.poll(() => workspace.shown().alert).toBe(UNCHANGED);
  workspace.server.release(UNDO);
  await expect.poll(() => answers(workspace, [UNDO, RENAME_B])).toEqual([UNDO, UNDO, RENAME_B]);
  await expect.poll(() => page(workspace)).toEqual([...RESTS(OLD, TWO_PARTS).slice(0, -1), UNCHANGED]);
});

it("stops an export when a press of the time of its click fails, also when a later command applies", async () => {
  const workspace = await decided(["accept", "accept"]);
  const texts = exports(workspace);
  await pressed(workspace, 2);
  await rename();
  await startExport();
  await nextUndo(workspace);
  workspace.server.act("barrier");
  workspace.server.release(UNDO);
  await expect.poll(() => [texts, document.querySelector(".export-card [role=status]")?.textContent]).toEqual([[], NOT_SAVED_SENTENCE]);
  await expect.poll(() => answers(workspace, [RENAME_B]).length).toBe(1);
  await frames(5);
  expect(texts).toEqual([]);
});

it("does not write a letter that shows into a paragraph that a new candidate took", async () => {
  const workspace = await decided(["reject", "reject"], "", undefined, 2, early);
  const edits = count(workspace, AUTHOR_EDITS);
  await pressed(workspace, 3);
  suggestOther(workspace.server);
  await nextUndo(workspace);
  // The page read the new candidate, and it draws its card on the saved text.
  await expect.poll(() => workspace.server.answered.some((name) => name.endsWith("000000259701"))).toBe(true);
  await frames(5);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), cards(), workspace.shown().editable,
    workspace.shown().alert]).toEqual([`${OLD}p`, [...TWO_PARTS, THIRD_PART.operation_id], true, UNCHANGED]);
  expect([serverText(workspace), count(workspace, AUTHOR_EDITS)]).toEqual([`${OLD}p`, edits]);
});

it("scrolls to no card at an answer when a letter is the last press", async () => {
  const workspace = await decided(["reject", "reject"], "p");
  await pressed(workspace, 2);
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  workspace.server.release(UNDO);
  await expect.poll(() => page(workspace)).toEqual(RESTS(OLD, SECOND_CARD));
  const scrolled = scroll.mock.contexts.filter((element) => (element as Element).matches(".block-proposal"));
  scroll.mockRestore();
  expect(scrolled).toEqual([]);
});

it("deletes a Chapter after the last press, and then opens the Chapter that the author clicked during the reads between them", async () => {
  const workspace = await decided(["reject", "reject"], "", (server) => { server.deleteChapter = true; });
  await pressed(workspace, 2);
  await deletesC();
  const list = openProposals(CHAPTER);
  workspace.server.hold(list);
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.server.isHeld(list)).toBe(true);
  await userEvent.click(workspace.button(CHAPTER_B));
  workspace.server.hold(REMOVE);
  workspace.server.release(list);
  await expect.poll(() => workspace.server.isHeld(REMOVE)).toBe(true);
  expect(answers(workspace, [UNDO, REMOVE])).toEqual([UNDO, UNDO]);
  await expect.poll(() => seen(workspace)).toEqual([OLD, TWO_PARTS]);
  workspace.server.release(REMOVE);
  await expect.poll(() => workspace.ready()).toMatchObject({ title: "Chapter B", editable: true });
  expect([answers(workspace, [REMOVE]), workspace.shown().alert]).toEqual([[REMOVE], undefined]);
});

it("refuses a switch when the save of the last press has no answer", async () => {
  const workspace = await start();
  await early(workspace);
  await click("[data-proposal-reject]");
  await expect.poll(cards).toEqual([]);
  await rests(workspace);
  await pressed(workspace, 2);
  await userEvent.click(workspace.button(CHAPTER_B));
  workspace.server.refuse.add(AUTHOR_EDITS);
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.shown().alert, workspace.shown().editable]).toEqual(["无法切换章节：请先完成当前输入。", true]);
  workspace.server.refuse.clear();
  dispatchEvent(new Event("online"));
  await expect.poll(() => [serverText(workspace), workspace.saveState()]).toEqual([OLD, "saved"]);
});

it("opens a candidate of another Chapter after the last press", async () => {
  const workspace = await decided(["reject", "reject"], "", (server) => {
    seedRun(server, CHAPTER_C, [RETURN_C]);
    server.run = JSON.parse(JSON.stringify(server.run).replaceAll(PROPOSAL, P2)) as typeof server.run;
    server.routes.set(`GET ${P}/proposals/${P2}`, () => jsonResponse(PROBLEM, 404));
  });
  const from = workspace.server.answered.length;
  await pressed(workspace, 2);
  await click("[data-proposal-return]");
  await frames(5);
  expect(seen(workspace)).toEqual([OLD, TWO_PARTS]);
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().alert]).toEqual(["Chapter C", false, undefined]);
  expect(workspace.server.answered.slice(from).filter((name) => [UNDO, SWITCH].includes(name))).toEqual([UNDO, UNDO, SWITCH]);
});
