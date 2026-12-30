import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { CHAPTER_B, CHAPTER_C, JUMP_PROPOSAL, P, RUN_START, SWITCH, openProposals, openWorkspace, seedSourceRun, suggestFromRun, LOCATION }
  from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, OTHER_PART, P2, PROPOSAL_READ, RECOVERY, ROUTES, THIRD_PART, TWO, cards, click, count, element, open, reroute,
  sentences, suggestOther, useDecisionPage, type Control, type Inspect, type Server, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { editInOtherTab } from "./other-page-lock.ts";
import { BLOCK, CHAPTER, PROJECT, jsonResponse } from "./scenario.ts";

// The cards of a Chapter show with its text, from the copy of the page, and its buttons work before the Chapter is open.
useDecisionPage();

const LIST = openProposals(CHAPTER);
const [FIRST, OTHER, THIRD_ID] = [FIRST_PART, OTHER_PART, THIRD_PART].map(({ operation_id }) => operation_id) as [string, string, string];
const LATER_RUN = "018f0000-0000-7001-8000-0000002739a1";
const PARTS = { ...TWO, bundle_policy: "none" };
const READY = { accept: false, reject: false };
const decisions = (workspace: Workspace) => workspace.server.requests.filter((name) => name.startsWith(`POST ${P}/proposals/`));
const button = (control: Control, operation = FIRST) =>
  element<HTMLButtonElement>(`[data-proposal-operation-id="${operation}"] [data-proposal-${control}]`);
const buttons = (operation = FIRST) => ({ accept: button("accept", operation)?.disabled, reject: button("reject", operation)?.disabled });
const press = (control: Control, operation = FIRST) => click(`[data-proposal-operation-id="${operation}"] [data-proposal-${control}]`);
const undo = () => userEvent.keyboard("{Meta>}z{/Meta}");
const arriving = (workspace: Workspace) => "arriving" in workspace.ready();
/** The paragraphs as the author sees them, also the ones that an Acceptance shows before its answer. */
const text = (workspace: Workspace) => [...workspace.editor().querySelectorAll<HTMLElement>(":scope > p")]
  .filter((block) => block.checkVisibility()).map((block) => block.innerText.trim()).join("/");
/** The page shows Chapter B, and it has the copy of Chapter A. */
async function away(fields: object = ONE, prepare: (server: Server) => void = () => {}) {
  const workspace = await open(fields, (server) => { server.undoEdits = true; prepare(server); });
  await expect.poll(() => workspace.server.answered.includes(PROPOSAL_READ)).toBe(true);
  await frames(3);
  await userEvent.click(workspace.button(CHAPTER_B));
  await workspace.opened("Chapter B");
  return workspace;
}
/** Clicks Chapter A, and no answer comes. */
async function arrives(workspace: Workspace) {
  workspace.server.holdsAnswers = () => true;
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => [workspace.shown().title, arriving(workspace)]).toEqual(["Chapter A", true]);
}
async function opens(workspace: Workspace) {
  workspace.server.releaseAll();
  await workspace.opened("Chapter A");
}
const rests = (workspace: Workspace) => expect.poll(() => [workspace.saveState(), workspace.shown().editable, arriving(workspace)]).toEqual(["saved", true, false]);
/** Each kind of frame until the call of the result. */
function eachFrame<Seen>(seen: () => Seen) {
  const found: string[] = [];
  let watches = true;
  const watch = () => {
    if (!watches) return;
    const now = JSON.stringify(seen());
    if (found.at(-1) !== now) found.push(now);
    requestAnimationFrame(watch);
  };
  watch();
  return () => {
    watches = false;
    return found.map((frame) => JSON.parse(frame) as Seen);
  };
}

it("shows the cards in the frame of the text, and the open moves nothing", async () => {
  const workspace = await away(PARTS, suggestOther);
  const seen = eachFrame(() => workspace.shown().title === "Chapter A" ? { cards: cards(), buttons: [FIRST, OTHER, THIRD_ID].map((id) => buttons(id)),
    tops: [...workspace.editor().children].map((block) => block.getBoundingClientRect().top) } : null);
  await arrives(workspace);
  await opens(workspace);
  await rests(workspace);
  await frames(5);
  const kinds = seen().filter((frame) => frame !== null);
  expect(kinds.length).toBe(1);
  expect(kinds[0]).toMatchObject({ cards: [FIRST, OTHER, THIRD_ID], buttons: [READY, READY, READY] });
});

it("shows the card from a read at a stay of the pointer", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; suggestFromRun(server, CHAPTER_C); });
  await workspace.copy(CHAPTER_C);
  await expect.poll(() => workspace.server.answered.includes(`GET ${P}/proposals/${JUMP_PROPOSAL}`)).toBe(true);
  await frames(2);
  workspace.server.holdsAnswers = () => true;
  workspace.button(CHAPTER_C).click();
  await expect.poll(() => [workspace.shown().title, element(".block-proposal")?.dataset.proposalId]).toEqual(["Chapter C", JUMP_PROPOSAL]);
});

const RESULT = { accept: "First new./Second/Third", reject: "Base/Second/Third", withdraw: "Base/Second/Third" };
it.each(["accept", "reject", "withdraw"] as const)("shows the result of a press before the open, and sends its command after the open: %s", async (control) => {
  const workspace = await away(control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE);
  await arrives(workspace);
  await press(control);
  await expect.poll(() => [text(workspace), cards()]).toEqual([RESULT[control], []]);
  const seen = eachFrame(() => [text(workspace), cards()]);
  expect([decisions(workspace), workspace.saveState()]).toEqual([[], "saving"]);
  await opens(workspace);
  await expect.poll(() => decisions(workspace)).toEqual([ROUTES[control]]);
  await rests(workspace);
  await frames(10);
  expect([seen(), sentences(), workspace.server.unexpected]).toEqual([[[RESULT[control], []]], [], []]);
  await workspace.reload();
  await expect.poll(() => [workspace.shown().title, text(workspace), cards()]).toEqual(["Chapter A", RESULT[control], []]);
});

it("does the press before the open and the letters of after the open in the order of the author", async () => {
  const workspace = await away();
  await arrives(workspace);
  await press("accept");
  await opens(workspace);
  await userEvent.click(workspace.editor().querySelectorAll(":scope > p")[2]!);
  await userEvent.keyboard("{End}!");
  await rests(workspace);
  expect(workspace.server.texts[CHAPTER]!.body).toBe("First new.\nSecond\nThird!");
});

it.each(["accept", "reject", "withdraw"] as const)("takes a press before the open back at ⌘Z, and sends no command: %s", async (control) => {
  const workspace = await away(control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE);
  await arrives(workspace);
  await press(control);
  await expect.poll(cards).toEqual([]);
  await undo();
  expect([cards(), text(workspace), button(control)?.disabled]).toEqual([[FIRST], "Base/Second/Third", false]);
  await opens(workspace);
  await rests(workspace);
  await frames(10);
  expect([decisions(workspace), cards(), button(control)?.disabled, workspace.shown().alert, count(workspace.server.requests, `POST ${P}/author-actions/undo`)])
    .toEqual([[], [FIRST], false, undefined, 0]);
});

it("takes only the last of two presses before the open back at one ⌘Z", async () => {
  const workspace = await away(PARTS);
  await arrives(workspace);
  await press("accept");
  await press("reject", OTHER);
  await undo();
  expect([cards(), text(workspace)]).toEqual([[OTHER], RESULT.accept]);
  await opens(workspace);
  await expect.poll(() => decisions(workspace)).toEqual([ROUTES.accept]);
  await rests(workspace);
  expect(cards()).toEqual([OTHER]);
});

it("keeps a press at one failed open, and sends it one time after the next open", async () => {
  const workspace = await away();
  await arrives(workspace);
  await press("accept");
  workspace.server.unreachableSwitch = 1;
  workspace.server.releaseAll();
  await expect.poll(() => decisions(workspace), { timeout: 8_000 }).toEqual([ROUTES.accept]);
  await rests(workspace);
  expect([text(workspace), workspace.shown().alert]).toEqual([RESULT.accept, undefined]);
}, 15_000);

it.each(["that the Server refuses", "of a Chapter that another tab deleted"])("ends a press after an open %s, and tells it on the earlier Chapter", async (kind) => {
  const workspace = await away();
  if (kind === "that the Server refuses") workspace.server.refuse.add(SWITCH);
  else {
    // The page reads the Chapter again before its command.
    workspace.server.deleteElsewhere(CHAPTER);
  }
  await arrives(workspace);
  await press("accept");
  await expect.poll(cards).toEqual([]);
  workspace.server.releaseAll();
  await expect.poll(() => [workspace.shown().title, workspace.shown().alert, arriving(workspace)], { timeout: 12_000 })
    .toEqual(["Chapter B", expect.stringMatching(/^无法打开.*本次请求未能执行。$/), false]);
  expect([decisions(workspace), workspace.shown().body]).toEqual([[], "Beta"]);
  if (kind !== "that the Server refuses") return;
  // The card has its buttons at the next click.
  workspace.server.refuse.delete(SWITCH);
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => [workspace.shown().title, cards(), buttons()]).toEqual(["Chapter A", [FIRST], READY]);
  await workspace.opened("Chapter A");
  await frames(5);
  expect(decisions(workspace)).toEqual([]);
}, 20_000);

it.each([["a third Chapter", CHAPTER_C, "Chapter C"], ["the earlier Chapter", CHAPTER_B, "Chapter B"]])(
  "does a press before the open, and then goes to %s that the author clicks at once", async (_name, next, title) => {
    const workspace = await away();
    await arrives(workspace);
    await press("accept");
    await userEvent.click(workspace.button(next));
    await frames(3);
    expect([workspace.shown().title, decisions(workspace)]).toEqual(["Chapter A", []]);
    workspace.server.releaseAll();
    await workspace.opened(title);
    await rests(workspace);
    const { requests } = workspace.server;
    expect([decisions(workspace), requests.indexOf(ROUTES.accept) < requests.lastIndexOf(SWITCH), workspace.server.texts[CHAPTER]!.body, workspace.server.currentChapter(),
      workspace.shown().alert]).toEqual([[ROUTES.accept], true, "First new.\nSecond\nThird", next, undefined]);
  });

it("does two presses before the open on two cards of one Proposal in their order", async () => {
  const workspace = await away(PARTS);
  await arrives(workspace);
  await press("accept");
  await press("reject", OTHER);
  await expect.poll(() => [text(workspace), cards()]).toEqual([RESULT.accept, []]);
  await opens(workspace);
  await expect.poll(() => decisions(workspace)).toEqual([ROUTES.accept, ROUTES.reject]);
  await rests(workspace);
  await frames(10);
  expect([workspace.server.texts[CHAPTER]!.body, cards(), sentences()]).toEqual(["First new.\nSecond\nThird", [], []]);
});

it("does one press before the open for each part of an atomic Proposal", async () => {
  const workspace = await away({ ...TWO, bundle_policy: "atomic" });
  await arrives(workspace);
  await press("accept");
  await expect.poll(() => [text(workspace), cards()]).toEqual(["First new./Second new./Third", []]);
  await opens(workspace);
  await expect.poll(() => workspace.server.texts[CHAPTER]!.body).toBe("First new.\nSecond new.\nThird");
  await rests(workspace);
  expect([decisions(workspace), cards()]).toEqual([[ROUTES.accept], []]);
});

it("hides the cards of the copy from a 重新生成 on, and its admission takes them out of the copy", async () => {
  const workspace = await away({ ...ONE, source: { ...LOCATION, kind: "agent_run_decision", run_id: "018f0000-0000-7001-8000-000000000472",
    decision_id: "018f0000-0000-7001-8000-000000000473" } }, (server) => {
    seedSourceRun(server, CHAPTER, [{ ...LOCATION, chapter_id: CHAPTER, manuscript_block_id: BLOCK }]);
    server.acceptRuns = server.admitRuns = true;
    server.runIds = [LATER_RUN];
  });
  workspace.server.hold(RUN_START);
  await click('[data-answer-actions] [aria-label="重新生成"]');
  await expect.poll(() => workspace.server.isHeld(RUN_START)).toBe(true);
  await arrives(workspace);
  await frames(3);
  expect(cards()).toEqual([]);
  // The admission closes the Proposal. The reads after it get no answer.
  Reflect.deleteProperty(workspace.server.lists, CHAPTER);
  const seen = eachFrame(cards);
  workspace.server.holdsAnswers = (name) => name !== RUN_START;
  workspace.server.release(RUN_START);
  await expect.poll(() => workspace.server.requests.includes(`GET ${P}/agent-runs/${LATER_RUN}`)).toBe(true);
  await frames(10);
  expect(seen()).toEqual([[]]);
  await opens(workspace);
  expect([cards(), decisions(workspace)]).toEqual([[], []]);
});

it("shows the cards of the copy with no buttons of a decision in a tab that does not edit", async () => {
  const workspace = await away();
  const end = await editInOtherTab(PROJECT);
  await expect.poll(() => element("[data-read-only-line]")).not.toBeNull();
  await frames(5);
  const reads = count(workspace.server.answered, LIST);
  workspace.server.hold(LIST);
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => [workspace.shown().title, cards()]).toEqual(["Chapter A", [FIRST]]);
  expect([buttons(), count(workspace.server.answered, LIST)]).toEqual([{}, reads]);
  end();
});

it("takes the card of the copy away at the list when another tab decided on it", async () => {
  const workspace = await away(ONE, suggestOther);
  workspace.server.derived.length = 0;
  await arrives(workspace);
  expect(cards()).toEqual([FIRST, THIRD_ID]);
  await opens(workspace);
  await expect.poll(cards).toEqual([FIRST]);
});

it("shows the later version of a candidate, and sends no command for a press on the earlier one", async () => {
  const workspace = await away();
  await workspace.server.editCandidateElsewhere(FIRST, "Later.", FIRST_PART.candidate_text);
  await arrives(workspace);
  await press("accept");
  await opens(workspace);
  await expect.poll(() => [element(".block-proposal-text")?.textContent, sentences()]).toEqual(["Later.", ["候选文字已变化。请检查当前版本。"]]);
  expect([decisions(workspace), text(workspace)]).toEqual([[], "Base/Second/Third"]);
});

it("shows the letters of the author in a candidate at the next click on its Chapter", async () => {
  const workspace = await open(ONE);
  await expect.poll(() => workspace.server.answered.includes(PROPOSAL_READ)).toBe(true);
  await frames(3);
  // No read gives the letter to the page before it goes away.
  for (const read of [LIST, PROPOSAL_READ]) workspace.server.hold(read);
  await userEvent.click(element(".block-proposal-text")!);
  await userEvent.keyboard("{End}!");
  await userEvent.click(workspace.button(CHAPTER_B));
  await workspace.opened("Chapter B");
  const seen = eachFrame(() => element(".block-proposal-text")?.textContent ?? null);
  await arrives(workspace);
  await opens(workspace);
  await expect.poll(() => element(".block-proposal-text")?.textContent).toBe("First new.!");
  expect(seen().filter((frame) => frame !== null)).toEqual(["First new.!"]);
});

it("keeps only the open suggestions of the last read of a Chapter", async () => {
  const workspace = await away(ONE, suggestOther);
  reroute(workspace.server, `GET ${P}/proposals/${P2}`, async (before, init) => {
    const answer = await (await before(init)).json() as { proposal: Inspect };
    return jsonResponse(answer);
  });
  await arrives(workspace);
  expect(cards().length).toBe(2);
  workspace.server.derived.length = 0;
  await opens(workspace);
  await expect.poll(cards).toEqual([FIRST]);
  await userEvent.click(workspace.button(CHAPTER_B));
  await workspace.opened("Chapter B");
  await arrives(workspace);
  expect(cards()).toEqual([FIRST]);
});
