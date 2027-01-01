import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, PROPOSAL, SWITCH, UNDO, VOLUME, openProposals }
  from "./chapter-arrival-harness.ts";
import { movesChapter } from "./chapter-move.ts";
import { acceptanceAnswer } from "./decision-answer-fixture.ts";
import { FIRST_PART, ONE, OTHER_PART, PROPOSAL_READ, ROUTES, SESSION, TWO, cards, click, keyOf, lostAnswer, reroute, useDecisionPage, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { NEW, OLD, P2, PART, READY, TWO_PARTS, WAITING, accepted, body, buttons, count, eachFrame, end, frameOfUndo, fromRun,
  heldUndo, listOther, proposals, redo, rests, serverText, start, undo } from "./undo-decision-page.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// Issue 2577, slice 3: ⌘Z after 接受 shows the earlier text and the card at the press, and the Server follows.
useDecisionPage();

const RENAME_B = `PATCH ${P}/chapters/${CHAPTER_B}`;
const UNCHANGED = "这次没有撤销，请稍后再试。";

it("shows the earlier text and the card in the frame of ⌘Z, and the buttons work after the answer", async () => {
  const workspace = await start();
  await accepted(workspace);
  workspace.server.holdAnswer(UNDO);
  expect(await frameOfUndo(() => [body(workspace), cards(), buttons(), workspace.footer()]))
    .toEqual([OLD, PART, WAITING, ""]);
  await heldUndo(workspace);
  expect([body(workspace), cards(), buttons(), workspace.footer()]).toEqual([OLD, PART, WAITING, ""]);
  const place = () => {
    const { top, height } = document.querySelector(".block-proposal")!.getBoundingClientRect();
    return [top, height];
  };
  const during = place();
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), serverText(workspace), buttons(), workspace.saveState(), workspace.footer()])
    .toEqual([OLD, OLD, READY, "saved", ""]);
  expect(place()).toEqual(during);
  // The caret is at the end of the change.
  const { anchorNode, anchorOffset, isCollapsed } = getSelection()!;
  expect([anchorNode?.textContent, anchorOffset, isCollapsed, document.activeElement === workspace.editor()])
    .toEqual(["Base", 4, true, true]);
  // 接受 of the card does it again.
  await accepted(workspace);
  expect(count(workspace, UNDO)).toBe(1);
});

it.each<[string, () => Promise<unknown>]>([
  ["a letter", () => userEvent.keyboard("a")],
  ["Enter", () => userEvent.keyboard("{Enter}")],
  ["a paste", async () => {
    await navigator.clipboard.writeText("pasted");
    await userEvent.keyboard("{Meta>}v{/Meta}");
  }],
  ["a paragraph command", () => userEvent.keyboard("{Meta>}{Alt>}1{/Alt}{/Meta}")],
])("does nothing at %s in the paragraph of the change from ⌘Z to its answer", async (_name, input) => {
  const workspace = await start();
  await accepted(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await end(0);
  await input();
  expect([body(workspace), cards(), document.querySelector("[data-manuscript-editor] h3")]).toEqual([OLD, PART, null]);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), serverText(workspace), buttons(), workspace.saveState()])
    .toEqual([OLD, OLD, READY, "saved"]);
  expect([count(workspace, AUTHOR_EDITS), workspace.shown().alert]).toEqual([0, undefined]);
});

it("takes input in the frame of the answer, before the reads of the candidates end", async () => {
  const workspace = await start();
  await accepted(workspace);
  const trees = count(workspace, `GET ${P}/manuscript/tree`);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  const list = openProposals(CHAPTER);
  workspace.server.hold(list);
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.server.isHeld(list)).toBe(true);
  await expect.poll(() => [workspace.shown().editable, document.activeElement === workspace.editor()]).toEqual([true, true]);
  // The caret is in the paragraph of the candidate, which takes no input. The next paragraph takes it.
  await userEvent.keyboard("x");
  await end(1);
  await userEvent.keyboard("l");
  expect([body(workspace), buttons()]).toEqual(["Base\nSecondl\nThird", WAITING]);
  expect(await frameOfUndo(() => body(workspace))).toBe(OLD);
  workspace.server.release(list);
  await expect.poll(() => [body(workspace), serverText(workspace), buttons(), workspace.saveState()])
    .toEqual([OLD, OLD, READY, "saved"]);
  // Only the Undo of a command of the tree reads the tree.
  expect([count(workspace, UNDO), count(workspace, `GET ${P}/manuscript/tree`)]).toEqual([1, trees]);
});

it("shows the accepted text again with a sentence when the undo changes nothing", async () => {
  const workspace = await start();
  await accepted(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await undo();
  workspace.server.act("barrier");
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), cards(), workspace.shown().alert, workspace.shown().editable, workspace.saveState()])
    .toEqual([NEW, [], UNCHANGED, true, "saved"]);
  expect([serverText(workspace), count(workspace, UNDO)]).toEqual([NEW, 1]);
});

/** Clicks 接受 and waits until its request, or with `answer` its answer, is held. */
async function heldAccept(workspace: Workspace, answer = true) {
  workspace.server[answer ? "holdAnswer" : "hold"](ROUTES.accept);
  await click("[data-proposal-accept]");
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
}
/** Releases the held answer of 接受, and holds the first reads of the new editor part until the call of the result. */
async function heldReads({ server }: Workspace) {
  const reads = [openProposals(CHAPTER), PROPOSAL_READ];
  for (const name of reads) server.hold(name);
  server.release(ROUTES.accept);
  await expect.poll(() => reads.map(server.isHeld)).toEqual([true, true]);
  return () => { for (const name of reads) server.release(name); };
}
const ACCEPTED = (workspace: Workspace) => [document.querySelector("[data-accepted-text]")?.textContent, cards()];

it("does ⌘Z during 接受 at the press, with a candidate from a Run of this page", async () => {
  const workspace = await start(ONE, fromRun);
  await heldAccept(workspace);
  workspace.server.holdAnswer(UNDO);
  expect(await frameOfUndo(() => [body(workspace), cards()])).toEqual([OLD, PART]);
  expect(count(workspace, UNDO)).toBe(0);
  workspace.server.release(ROUTES.accept);
  await heldUndo(workspace);
  expect([body(workspace), cards(), buttons()]).toEqual([OLD, PART, WAITING]);
  workspace.server.release(UNDO);
  await expect.poll(() => [serverText(workspace), buttons(), workspace.saveState(), workspace.shown().editable])
    .toEqual([OLD, READY, "saved", true]);
  expect([count(workspace, UNDO), workspace.shown().alert]).toEqual([1, undefined]);
});

it.each([["⌘Z", 1, `${OLD}p`], ["⌘Z ⌘Z", 2, OLD]] as const)(
  "does %s of the time between the answer of 接受 and the reads of the new editor part", async (_name, presses, text) => {
  const workspace = await start(ONE, fromRun);
  await end(2);
  await userEvent.keyboard("p");
  await expect.poll(() => [serverText(workspace), workspace.saveState()]).toEqual([`${OLD}p`, "saved"]);
  await heldAccept(workspace);
  const readsAnswer = await heldReads(workspace);
  expect(body(workspace)).toBe(`${NEW}p`);
  for (let press = 0; press < presses; press += 1) await undo();
  readsAnswer();
  await expect.poll(() => [body(workspace), serverText(workspace), buttons(), workspace.saveState()])
    .toEqual([text, text, READY, "saved"]);
  expect(count(workspace, UNDO)).toBe(1);
});

it.each([["the list", () => {}], ["a Run of this page", fromRun]] as const)(
  "sends no undo when the Server does not apply the 接受 of a candidate from %s", async (_name, prepare) => {
  let refuses = true;
  const workspace = await start(ONE, (server) => {
    prepare(server);
    reroute(server, ROUTES.accept, async (before, init) => refuses ? jsonResponse(await acceptanceAnswer(String(init?.body),
      keyOf(init), SESSION, PROPOSAL, { kind: "refused", reason: "not_eligible" })) : before(init));
  });
  await end(2);
  await userEvent.keyboard("p");
  await expect.poll(() => [serverText(workspace), workspace.saveState()]).toEqual([`${OLD}p`, "saved"]);
  await heldAccept(workspace, false);
  await undo();
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => [buttons(), workspace.shown().editable]).toEqual([READY, true]);
  await frames(5);
  // The press is gone: the letter before 接受 stays, and so does the next 接受.
  expect([body(workspace), count(workspace, UNDO)]).toEqual([`${OLD}p`, 0]);
  refuses = false;
  await accepted(workspace, `${NEW}p`);
  expect(count(workspace, UNDO)).toBe(0);
});

it("ends the undo of a 接受 that did not go out, and the next 接受 stays", async () => {
  const workspace = await start();
  const { server } = workspace;
  // A letter in the candidate gives it a new Revision, so the decision reads its Proposal before its command.
  const reads: (() => void)[] = [];
  let waits = true;
  reroute(server, PROPOSAL_READ, (before, init) => waits
    ? new Promise((resolve) => { reads.push(() => { resolve(jsonResponse({ schema_id: "storyos.problem.v1",
      code: "resource_unavailable", message: "No." }, 404)); }); }) : before(init));
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}y");
  await expect.poll(() => [count(workspace, AUTHOR_EDITS), workspace.saveState()]).toEqual([1, "saved"]);
  await click("[data-proposal-accept]");
  await expect.poll(() => document.querySelector("[data-accepted-text]")?.textContent).toBe("First new.y");
  await undo();
  await expect.poll(() => reads.length).toBeGreaterThan(1);
  waits = false;
  for (const release of reads) release();
  await expect.poll(() => document.body.textContent).toContain("本次请求未能执行。");
  await accepted(workspace, "First new.y\nSecond\nThird");
  await end(2);
  await userEvent.keyboard("s");
  await expect.poll(() => [serverText(workspace), workspace.saveState()]).toEqual(["First new.y\nSecond\nThirds", "saved"]);
  expect([count(workspace, ROUTES.accept), count(workspace, UNDO)]).toEqual([1, 0]);
});

it.each([["the list", () => {}], ["a Run of this page", fromRun]] as const)(
  "ends the undo of a 接受 with no answer, with a candidate from %s, and the card takes the next 接受", async (_name, prepare) => {
  const workspace = await start(ONE, prepare);
  let lost = true;
  reroute(workspace.server, ROUTES.accept, (before, init) => lost ? lostAnswer() : before(init));
  await heldAccept(workspace, false);
  await undo();
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => document.body.textContent).toContain("本次请求未能执行。");
  expect(document.querySelector("[data-accepted-text]")).toBeNull();
  lost = false;
  await click("[data-proposal-accept]");
  await expect.poll(() => [body(workspace), cards(), workspace.saveState(), workspace.shown().editable])
    .toEqual([NEW, [], "saved", true]);
  expect(count(workspace, UNDO)).toBe(0);
  // The card that comes back starts with 接受.
  workspace.server.hold(UNDO);
  expect(await frameOfUndo(buttons)).toEqual(WAITING);
  await heldUndo(workspace);
  workspace.server.release(UNDO);
  await expect.poll(buttons).toEqual(READY);
});

it("takes the letters after the 接受, the 接受, and the letters before it back, one at each press", async () => {
  const workspace = await start();
  await end(2);
  await userEvent.keyboard("p");
  await expect.poll(() => [serverText(workspace), workspace.saveState()]).toEqual([`${OLD}p`, "saved"]);
  await accepted(workspace, `${NEW}p`);
  await end(1);
  await userEvent.keyboard("l");
  // The letter after 接受, also before its save, then the Acceptance, and then the letter before it.
  expect(await frameOfUndo(() => [body(workspace), cards()])).toEqual([`${NEW}p`, []]);
  workspace.server.hold(UNDO);
  expect(await frameOfUndo(() => [body(workspace), cards()])).toEqual([`${OLD}p`, PART]);
  await heldUndo(workspace);
  expect(await frameOfUndo(() => body(workspace))).toBe(OLD);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), serverText(workspace), buttons(), workspace.saveState()])
    .toEqual([OLD, OLD, READY, "saved"]);
  expect([count(workspace, UNDO), workspace.shown().alert]).toEqual([1, undefined]);
});

/** 接受, two sentences in its paragraph with an act between them, and ⌘Z for each of the three. */
async function sentencesTakenBack() {
  const workspace = await start();
  await accepted(workspace);
  await end(0);
  await userEvent.keyboard(" Rain fell.");
  await rests(workspace);
  await end(1);
  await end(0);
  await userEvent.keyboard("{Enter}");
  await rests(workspace);
  for (const text of ["First new. Rain fell.\nSecond\nThird", NEW, OLD]) {
    await undo();
    await expect.poll(() => body(workspace)).toBe(text);
  }
  await expect.poll(() => [buttons(), workspace.saveState()]).toEqual([READY, "saved"]);
  return workspace;
}

// Issue 2640: the 接受 that does a taken back one again is its redo, so the steps after it come next.
it("gives the sentence after a 接受 back with ⇧⌘Z when the author accepts again, and ⌘Z takes them back in their order", async () => {
  const workspace = await sentencesTakenBack();
  // The text of the 接受 is not there, so ⇧⌘Z has nothing to give, and it loses nothing.
  await redo();
  await frames(3);
  expect([body(workspace), cards()]).toEqual([OLD, PART]);
  await accepted(workspace);
  const [one, two] = ["First new. Rain fell.\nSecond\nThird", "First new. Rain fell.\n\nSecond\nThird"];
  const shown: unknown[] = [];
  for (const press of [redo, redo, redo, undo, redo, undo, undo]) {
    await press();
    await frames(3);
    shown.push(body(workspace));
  }
  expect(shown).toEqual([one, two, two, one, two, one, NEW]);
  await undo();
  await expect.poll(() => [body(workspace), serverText(workspace), buttons(), workspace.saveState()]).toEqual([OLD, OLD, READY, "saved"]);
});

// The Server gives the second paragraph of the candidate a new identity at each 接受.
it.each([["after the answer", false], ["before the answer", true]])(
  "gives the texts in the second paragraph of a 接受 back when ⇧⌘Z comes %s of the next one", async (_name, held) => {
    const [text, sentence, line] = ["First new.\nMore.\nSecond\nThird", "First new.\nMore. Rain fell.\nSecond\nThird",
      "First new.\nMore. Rain fell.\n\nSecond\nThird"];
    const workspace = await start({ ...ONE, operations: [{ ...FIRST_PART, candidate_text: "First new.\nMore." }] });
    await accepted(workspace, text);
    await end(1);
    await userEvent.keyboard(" Rain fell.");
    await rests(workspace);
    await userEvent.keyboard("{Enter}");
    await rests(workspace);
    for (const shown of [sentence, text, OLD]) {
      await undo();
      await expect.poll(() => body(workspace)).toBe(shown);
    }
    await expect.poll(() => [buttons(), workspace.saveState()]).toEqual([READY, "saved"]);
    if (held) {
      workspace.server.hold(ROUTES.accept);
      await click("[data-proposal-accept]");
      await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
    } else await accepted(workspace, text);
    await redo();
    if (held) workspace.server.release(ROUTES.accept);
    await expect.poll(() => body(workspace)).toBe(sentence);
    await redo();
    await expect.poll(() => [body(workspace), serverText(workspace), workspace.saveState()]).toEqual([line, line, "saved"]);
    for (const shown of [sentence, text, OLD]) {
      await undo();
      await expect.poll(() => body(workspace)).toBe(shown);
    }
    await expect.poll(() => [serverText(workspace), buttons(), workspace.saveState()]).toEqual([OLD, READY, "saved"]);
  });

it("gives a sentence in another paragraph back at once with ⇧⌘Z, with no second 接受", async () => {
  const workspace = await start();
  await accepted(workspace);
  await end(2);
  await userEvent.keyboard(" Rain fell.");
  await rests(workspace);
  await undo();
  await undo();
  await expect.poll(() => [body(workspace), buttons(), workspace.saveState()]).toEqual([OLD, READY, "saved"]);
  await redo();
  await expect.poll(() => [body(workspace), serverText(workspace), cards(), workspace.saveState()])
    .toEqual([`${OLD} Rain fell.`, `${OLD} Rain fell.`, PART, "saved"]);
  await accepted(workspace, `${NEW} Rain fell.`);
});

it("keeps the sentence for ⇧⌘Z when the second 接受 fails, and the author accepts again", async () => {
  const workspace = await sentencesTakenBack();
  let refuses = true;
  reroute(workspace.server, ROUTES.accept, (before, init) => refuses ? lostAnswer() : before(init));
  const sent = count(workspace, ROUTES.accept);
  await click("[data-proposal-accept]");
  await expect.poll(() => [count(workspace, ROUTES.accept) > sent, body(workspace), buttons(), cards()], { timeout: 8000 })
    .toEqual([true, OLD, READY, PART]);
  refuses = false;
  await accepted(workspace);
  await redo();
  await expect.poll(() => body(workspace)).toBe("First new. Rain fell.\nSecond\nThird");
});

it.each<[string, (init?: RequestInit) => Promise<Response> | Response]>([["gets no answer", lostAnswer],
  ["is refused", () => jsonResponse({ schema_id: "storyos.problem.v1", code: "invalid_request", message: "No." }, 422)],
  ["conflicts", async (init) => jsonResponse(await acceptanceAnswer(String(init?.body), keyOf(init), SESSION, PROPOSAL,
    { kind: "conflicted", reason: "changed_head" }))]])(
  "keeps both sentences for ⇧⌘Z when ⇧⌘Z ⇧⌘Z came during the second 接受, which %s", async (_name, fails) => {
    const workspace = await sentencesTakenBack();
    let refuses = true;
    reroute(workspace.server, ROUTES.accept, (before, init) => refuses ? fails(init) : before(init));
    workspace.server.hold(ROUTES.accept);
    await click("[data-proposal-accept]");
    await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
    await redo();
    await redo();
    workspace.server.release(ROUTES.accept);
    await expect.poll(() => [body(workspace), buttons(), cards()], { timeout: 8000 }).toEqual([OLD, READY, PART]);
    await frames(5);
    refuses = false;
    await accepted(workspace);
    for (const text of ["First new. Rain fell.\nSecond\nThird", "First new. Rain fell.\n\nSecond\nThird"]) {
      await redo();
      await expect.poll(() => body(workspace)).toBe(text);
    }
    await undo();
    await expect.poll(() => body(workspace)).toBe("First new. Rain fell.\nSecond\nThird");
  });

it.each<[string, (workspace: Workspace) => Promise<unknown>, string]>([
  ["a letter", async (workspace) => { await end(2); await userEvent.keyboard("x"); await rests(workspace); }, `${NEW}x`],
  ["a new small heading", async (workspace) => {
    await end(2);
    await userEvent.keyboard("{Meta>}{Alt>}1{/Alt}{/Meta}");
    await rests(workspace);
  }, NEW],
])("gives no sentence back when %s came before the next 接受", async (_name, act, text) => {
  const workspace = await sentencesTakenBack();
  await act(workspace);
  await accepted(workspace, text);
  await redo();
  await frames(5);
  expect(body(workspace)).toBe(text);
});

it("gives no sentence back when the author rejects the suggestion that ⌘Z gave back", async () => {
  const workspace = await sentencesTakenBack();
  await click("[data-proposal-reject]");
  await expect.poll(cards).toEqual([]);
  await rests(workspace);
  await redo();
  await frames(5);
  expect(body(workspace)).toBe(OLD);
});

it("takes the 接受 back while the save of the undo of a first line is on its way", async () => {
  const workspace = await start();
  await accepted(workspace);
  const second = () => workspace.server.texts[CHAPTER]!.blocks![1]!.first_line;
  await applyTrustedInput({ operation: "click_block_start", block: 1 });
  await userEvent.keyboard("{Backspace}");
  await expect.poll(() => [second(), workspace.saveState()]).toEqual(["flush", "saved"]);
  workspace.server.hold(AUTHOR_EDITS);
  await undo();
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  // The Undo of the 接受 needs the save that takes the first line back.
  expect(await frameOfUndo(() => [body(workspace), cards()])).toEqual([OLD, PART]);
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => [body(workspace), serverText(workspace), second(), buttons(), workspace.saveState()])
    .toEqual([OLD, OLD, undefined, READY, "saved"]);
  expect([count(workspace, UNDO), workspace.shown().alert]).toEqual([1, undefined]);
});

it("takes the rename before the 接受 back with a second press, and shows both at the presses", async () => {
  const workspace = await start();
  await click(`[data-chapter-menu="${CHAPTER_B}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard("{ArrowRight}!{Enter}");
  await expect.poll(() => [workspace.server.answered.includes(RENAME_B), withoutNumber(workspace.button(CHAPTER_B).textContent)])
    .toEqual([true, "Chapter B!"]);
  await accepted(workspace);
  workspace.server.hold(UNDO);
  await undo();
  // ⇧⌘Z takes the press that waits for the rename away.
  await undo();
  await redo();
  expect(body(workspace)).toBe(OLD);
  await undo();
  await heldUndo(workspace);
  expect([body(workspace), withoutNumber(workspace.button(CHAPTER_B).textContent)]).toEqual([OLD, "Chapter B"]);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), withoutNumber(workspace.button(CHAPTER_B).textContent), buttons(), workspace.footer()])
    .toEqual([OLD, "Chapter B", READY, ""]);
  expect(count(workspace, UNDO)).toBe(2);
});

it("shows the accepted text with a sentence when the page does not know the answer of the undo", async () => {
  const workspace = await start();
  await accepted(workspace);
  workspace.server.hold(UNDO);
  workspace.server.undoEdits = false;
  workspace.server.routes.set(UNDO, () => jsonResponse({ status: "ok" }));
  await undo();
  await heldUndo(workspace);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), workspace.saveState(), workspace.shown().editable, cards(), workspace.shown().alert])
    .toEqual([NEW, "saved", true, [], UNCHANGED]);
});

it("keeps the earlier text while the undo has no answer, and finds the result with no press", async () => {
  const workspace = await start();
  await accepted(workspace);
  workspace.server.hold(UNDO);
  workspace.server.lostUndo = 1;
  await undo();
  await heldUndo(workspace);
  expect([body(workspace), workspace.shown().editable, workspace.shown().alert]).toEqual([OLD, true, undefined]);
  const seen = eachFrame(() => [body(workspace), cards()]);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), serverText(workspace), workspace.saveState(), workspace.shown().editable, buttons()])
    .toEqual([OLD, OLD, "saved", true, READY]);
  expect(seen()).toEqual([[OLD, PART]]);
  expect([workspace.server.undoKeys.length, new Set(workspace.server.undoKeys).size]).toEqual([2, 1]);
});

/** An Undo with no effect. */
const unchanged = (effect: object) => ({ ...undoFixture, receipt: { ...undoFixture.receipt, result: "conflicted", author_action_sequence: null,
  authoritative_commit_ids: [], authoritative_revision_ids: [] }, effect });

it("opens the later Revision of another tab", async () => {
  // The page opens again with a new Editor Session.
  const workspace = await start(ONE, (server) => { server.sessionBases = true; });
  const { server } = workspace;
  await accepted(workspace);
  server.undo = true;
  server.undoAnswer = () => {
    // Another tab changed the first paragraph of the Chapter.
    const { blocks } = server.texts[CHAPTER]!;
    server.editElsewhere(CHAPTER);
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: "Later.\nSecond\nThird",
      blocks: blocks!.map((block, at) => at === 0 ? { ...block, text: "Later." } : block) };
    return unchanged({ kind: "conflicted", reason: "frontier_mismatch", current_author_undo_frontier_sequence: server.act("tree", () => {}) });
  };
  await undo();
  await expect.poll(() => [body(workspace), workspace.saveState(), workspace.shown().editable])
    .toEqual(["Later.\nSecond\nThird", "saved", true]);
});

// Another tab changed the text and took that back, so the Acceptance is the latest open act again, on a later Revision.
it("takes the Acceptance back at the press after a conflict of only the base", async () => {
  const workspace = await start();
  const { server } = workspace;
  await accepted(workspace);
  server.undo = true;
  server.undoAnswer = () => {
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, revision: "018f0000-0000-7001-8000-000000263201" };
    return unchanged({ kind: "conflicted", reason: "wrong_target_head" });
  };
  await undo();
  await expect.poll(() => [body(workspace), workspace.shown().alert, workspace.saveState()]).toEqual([NEW, UNCHANGED, "saved"]);
  server.undo = false;
  await undo();
  await expect.poll(() => [body(workspace), serverText(workspace), workspace.shown().alert, buttons(), workspace.saveState()])
    .toEqual([OLD, OLD, undefined, READY, "saved"]);
  expect(count(workspace, UNDO)).toBe(2);
});

// The reversal is a later act of the Server, and nothing goes back past it.
it("goes on to the letter before the Acceptance at the press after a reversal", async () => {
  const workspace = await start();
  const { server } = workspace;
  await end(2);
  await userEvent.keyboard("p");
  await expect.poll(workspace.saveState).toBe("saved");
  await accepted(workspace, `${NEW}p`);
  server.undo = true;
  server.undoAnswer = () => {
    const author_action_sequence = server.act("barrier");
    return { ...undoFixture, receipt: { ...undoFixture.receipt, result: "proposal_revised", author_action_sequence, authoritative_commit_ids: [],
      authoritative_revision_ids: [], proposal_revision_ids: ["018f0000-0000-7001-8000-000000263202"] },
    effect: { kind: "reversal_required", proposal_id: "018f0000-0000-7001-8000-000000263203",
      proposal_revision_id: "018f0000-0000-7001-8000-000000263202", author_action_sequence, source_sequence: "2" } };
  };
  await undo();
  await expect.poll(() => [body(workspace), workspace.footer(), workspace.saveState()]).toEqual([`${NEW}p`, "", "saved"]);
  await undo();
  await expect.poll(() => [body(workspace), serverText(workspace), workspace.shown().alert, workspace.saveState()]).toEqual([NEW, NEW, undefined, "saved"]);
  expect(count(workspace, UNDO)).toBe(1);
});

it("shows the other Chapter at a click during the wait, and the switch waits for the undo", async () => {
  const workspace = await start();
  await accepted(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  workspace.pointer(CHAPTER_B, true);
  workspace.stay();
  await expect.poll(() => workspace.stayTimers(CHAPTER_B)).toBe(0);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  await frames(5);
  expect([workspace.server.isHeld(UNDO), count(workspace, SWITCH)]).toEqual([true, 0]);
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable, serverText(workspace)])
    .toEqual(["Chapter B", false, true, OLD]);
});

const titles = () => [...document.querySelectorAll("[data-chapter-title]")].map((item) => withoutNumber(item.textContent));
const row = async (chapterId: string, name: string) => {
  await click(`[data-chapter-menu="${chapterId}"]`);
  await click(`[data-menu-row="${name}"]`);
};
it.each<[string, () => Promise<unknown>, string, string[]]>([
  ["the move of a Chapter", () => movesChapter(CHAPTER_B, "before", CHAPTER), RENAME_B, ["Chapter B", "Chapter A", "Chapter C"]],
  ["the rename of a Chapter", async () => {
    await row(CHAPTER_B, "rename");
    await userEvent.keyboard("{ArrowRight}!{Enter}");
  }, RENAME_B, ["Chapter A", "Chapter B!", "Chapter C"]],
  ["a new Chapter", async () => {
    await row(CHAPTER_C, "after");
    await userEvent.keyboard("Chapter D{Enter}");
  }, `POST ${P}/volumes/${VOLUME}/chapters`, ["Chapter A", "Chapter B", "Chapter C", "Chapter D"]],
  ["a new Volume", async () => {
    await click("[data-add-chapter]");
    await click("[data-create-volume-action]");
    await userEvent.keyboard("Volume B{Enter}");
  }, `POST ${P}/volumes`, ["Chapter A", "Chapter B", "Chapter C"]],
  ["the removal of a Chapter", async () => {
    await row(CHAPTER_C, "delete");
    await click(`[data-confirm-delete-chapter="${CHAPTER_C}"]`);
  }, `DELETE ${P}/chapters/${CHAPTER_C}`, ["Chapter A", "Chapter B"]],
])("sends %s after the undo", async (_name, act, command, tree) => {
  const workspace = await start(ONE, (server) => { server.deleteChapter = true; });
  await accepted(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await act();
  await expect.poll(titles).toEqual(tree);
  await frames(5);
  expect(count(workspace, command)).toBe(0);
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.server.answered.filter((name) => [UNDO, command].includes(name))).toEqual([UNDO, command]);
  expect([serverText(workspace), titles(), workspace.shown().alert]).toEqual([OLD, tree, undefined]);
});

it("takes the move of a Chapter after ⌘Z ⌘Z back only with a later press", async () => {
  const workspace = await start();
  await accepted(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  // The move ends the press that waits.
  await undo();
  await movesChapter(CHAPTER_B, "before", CHAPTER);
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.server.answered.includes(RENAME_B), buttons()]).toEqual([true, READY]);
  await frames(5);
  expect([titles(), count(workspace, UNDO)]).toEqual([["Chapter B", "Chapter A", "Chapter C"], 1]);
  await undo();
  await expect.poll(titles).toEqual(["Chapter A", "Chapter B", "Chapter C"]);
  expect([body(workspace), cards(), count(workspace, UNDO)]).toEqual([OLD, PART, 2]);
});

const REMOVAL = { ...FIRST_PART, operation_kind: "removal", candidate_text: "", explanation: "Not needed." };
it.each<[string, object, string]>([
  ["a removal", { ...ONE, operations: [REMOVAL] }, "Second\nThird"],
  ["a text with more paragraphs", { ...ONE, operations: [{ ...FIRST_PART, candidate_text: "One.\nTwo.\nThree." }] },
    "One.\nTwo.\nThree.\nSecond\nThird"],
  ["a whole group", { ...TWO, bundle_policy: "atomic" }, "First new.\nSecond new.\nThird"],
])("shows the Blocks from before %s, with its cards", async (_name, fields, text) => {
  const workspace = await start(fields);
  const before = cards();
  await accepted(workspace, text);
  workspace.server.holdAnswer(UNDO);
  expect(await frameOfUndo(() => [body(workspace), cards()])).toEqual([OLD, before]);
  await heldUndo(workspace);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), cards(), buttons().every(([, disabled]) => !disabled), workspace.saveState()])
    .toEqual([OLD, before, true, "saved"]);
});

it("gives only the accepted part of a Proposal back, and the other card stays", async () => {
  const workspace = await start({ ...TWO, bundle_policy: "independent" });
  await click("[data-proposal-accept]");
  await expect.poll(() => [cards(), body(workspace), workspace.saveState(), workspace.shown().editable])
    .toEqual([[OTHER_PART.operation_id], NEW, "saved", true]);
  workspace.server.holdAnswer(UNDO);
  expect(await frameOfUndo(() => [body(workspace), cards()]))
    .toEqual([OLD, [FIRST_PART.operation_id, OTHER_PART.operation_id]]);
  await heldUndo(workspace);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), cards(), buttons()])
    .toEqual([OLD, [FIRST_PART.operation_id, OTHER_PART.operation_id], [...READY, ...READY]]);
});

it.each([["⌘Z ⌘Z", undo, "Third"], ["⌘Z ⌘Z ⇧⌘Z", async () => { await undo(); await redo(); }, "Thirdp"]] as const)(
  "counts the presses of %s before the answer of 接受", async (_name, more, third) => {
  const workspace = await start();
  await end(2);
  await userEvent.keyboard("p");
  await expect.poll(() => [serverText(workspace), workspace.saveState()]).toEqual([`${OLD}p`, "saved"]);
  await heldAccept(workspace);
  await undo();
  await more();
  expect(count(workspace, UNDO)).toBe(0);
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => [body(workspace), serverText(workspace), buttons(), workspace.saveState(), workspace.shown().editable])
    .toEqual([`Base\nSecond\n${third}`, `Base\nSecond\n${third}`, READY, "saved", true]);
});

it("shows the text with no card of the 接受 when another candidate has its paragraph", async () => {
  const workspace = await start();
  await heldAccept(workspace);
  workspace.server.release(ROUTES.accept);
  listOther(workspace.server, { ...FIRST_PART, operation_id: OTHER_PART.operation_id, candidate_text: "Other." });
  await expect.poll(() => [body(workspace), proposals(), workspace.saveState(), workspace.shown().editable])
    .toEqual([NEW, [P2], "saved", true]);
  workspace.server.hold(UNDO);
  expect(await frameOfUndo(() => [body(workspace), proposals()])).toEqual([OLD, [P2]]);
  await heldUndo(workspace);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), serverText(workspace), proposals(), buttons()]).toEqual([OLD, OLD, [P2], READY]);
});

it("keeps the card in each frame when the Server gives a new Proposal in its place", async () => {
  const workspace = await start();
  await accepted(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  listOther(workspace.server, FIRST_PART);
  const shown = eachFrame(() => [body(workspace), cards(), buttons().map(([name]) => name)]);
  workspace.server.release(UNDO);
  await expect.poll(() => [proposals(), buttons()]).toEqual([[P2], READY]);
  expect(shown()).toEqual([[OLD, PART, ["接受", "拒绝"]]]);
});

it("takes each letter in another card from ⌘Z to the end of the reads", async () => {
  const workspace = await start({ ...TWO, bundle_policy: "independent" });
  const card = ({ operation_id: id }: typeof FIRST_PART, inside = "") =>
    `.block-proposal[data-proposal-operation-id="${id}"] ${inside}`;
  await click(card(OTHER_PART, "[data-proposal-accept]"));
  await expect.poll(() => [cards(), body(workspace), workspace.saveState(), workspace.shown().editable])
    .toEqual([PART, "Base\nSecond new.\nThird", "saved", true]);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  const text = () => document.querySelector(card(FIRST_PART, ".block-proposal-text"))?.textContent;
  await userEvent.click(document.querySelector(card(FIRST_PART, ".block-proposal-text"))!);
  await userEvent.keyboard("{End}y");
  expect(text()).toBe("First new.y");
  const list = openProposals(CHAPTER);
  workspace.server.hold(list);
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.server.isHeld(list), workspace.shown().editable]).toEqual([true, true]);
  await userEvent.click(document.querySelector(card(FIRST_PART, ".block-proposal-text"))!);
  await userEvent.keyboard("{End}y");
  expect(text()).toBe("First new.yy");
  workspace.server.release(list);
  await expect.poll(() => [body(workspace), buttons(), workspace.saveState(), text()])
    .toEqual([OLD, [...READY, ...READY], "saved", "First new.yy"]);
});

it("exports after the undo", async () => {
  const workspace = await start();
  await accepted(workspace);
  const exported: string[] = [];
  workspace.server.routes.set(`POST ${P}/manuscript/exports`, () => {
    exported.push(serverText(workspace));
    return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "No." }, 404);
  });
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await click("[data-export-entry]");
  await click("[data-export-start]");
  await expect.poll(() => document.body.textContent).toContain("正在导出…");
  expect(exported).toEqual([]);
  workspace.server.release(UNDO);
  await expect.poll(() => exported[0]).toBe(OLD);
});

/** Accepts the two parts of an independent Proposal, after a letter in the third paragraph. */
async function twoAccepted() {
  const workspace = await start({ ...TWO, bundle_policy: "independent" });
  await end(2);
  await userEvent.keyboard("p");
  await expect.poll(() => [serverText(workspace), workspace.saveState()]).toEqual([`${OLD}p`, "saved"]);
  for (const text of ["First new.\nSecond\nThirdp", BOTH]) {
    await click("[data-proposal-accept]");
    await expect.poll(() => [body(workspace), workspace.saveState(), workspace.shown().editable]).toEqual([text, "saved", true]);
  }
  expect(cards()).toEqual([]);
  return workspace;
}
const BOTH = "First new.\nSecond new.\nThirdp";

it("takes two Acceptances and the letter before them back with three presses before the first answer", async () => {
  const workspace = await twoAccepted();
  workspace.server.hold(UNDO);
  for (let press = 0; press < 3; press += 1) await undo();
  await heldUndo(workspace);
  expect([body(workspace), cards()]).toEqual([OLD, TWO_PARTS]);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), serverText(workspace), cards(), buttons(), workspace.saveState()])
    .toEqual([OLD, OLD, TWO_PARTS, [...READY, ...READY], "saved"]);
  expect([count(workspace, UNDO), workspace.shown().alert]).toEqual([2, undefined]);
});

it("keeps the buttons and the height of the card when the undo of the first part gives a new Proposal", async () => {
  const workspace = await twoAccepted();
  await undo();
  await expect.poll(() => [cards(), buttons(), workspace.saveState()]).toEqual([[OTHER_PART.operation_id], READY, "saved"]);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  const first = () => document.querySelector<HTMLElement>(`[data-proposal-operation-id="${FIRST_PART.operation_id}"]`)!;
  const height = first().getBoundingClientRect().height;
  const shown = eachFrame(() => [[...first().querySelectorAll("button")].map((button) => button.textContent),
    first().getBoundingClientRect().height]);
  const read = `GET ${P}/proposals/018f0000-0000-7001-8000-000000257801`;
  workspace.server.hold(read);
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.server.isHeld(read)).toBe(true);
  expect([...first().querySelectorAll("button")].map((button) => [button.textContent, button.disabled])).toEqual(WAITING);
  workspace.server.release(read);
  await expect.poll(() => [cards(), buttons()]).toEqual([TWO_PARTS, [...READY, ...READY]]);
  expect(shown()).toEqual([[["接受", "拒绝"], height]]);
});

it("keeps the card and the protection of its paragraph after a failed read of the list, until a read gives it", async () => {
  const workspace = await start();
  await accepted(workspace);
  const list = openProposals(CHAPTER);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  workspace.server.refuse.add(list);
  const before = workspace.server.answered.filter((name) => name === list).length;
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.server.answered.filter((name) => name === list).length).toBeGreaterThan(before);
  await expect.poll(() => [serverText(workspace), workspace.saveState(), workspace.shown().editable]).toEqual([OLD, "saved", true]);
  await end(0);
  await userEvent.keyboard("x");
  expect([body(workspace), cards(), buttons(), count(workspace, AUTHOR_EDITS)]).toEqual([OLD, PART, WAITING, 0]);
  workspace.server.refuse.delete(list);
  await end(1);
  await userEvent.keyboard("s");
  await expect.poll(() => [body(workspace), buttons(), workspace.saveState()]).toEqual(["Base\nSeconds\nThird", READY, "saved"]);
});

it.each([["a message", async () => {
  await click('textarea[name="assistant-message"]');
  await userEvent.keyboard("Help.{Enter}");
}], ["重新生成", () => click('[data-answer-actions] [aria-label="重新生成"]')]] as const)(
  "sends %s after the undo", async (_name, send) => {
  const workspace = await start(ONE, (server) => {
    fromRun(server);
    server.acceptRuns = true;
  });
  await accepted(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await send();
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  const { runRequests } = workspace.server;
  expect([runRequests.length, body(workspace)]).toEqual([0, OLD]);
  workspace.server.release(UNDO);
  await expect.poll(() => runRequests.map(({ answered }) => answered.includes(UNDO))).toEqual([true]);
  expect([body(workspace), serverText(workspace)]).toEqual([OLD, OLD]);
});
