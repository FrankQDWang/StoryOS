import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, JUMP_PROPOSAL, P, READ_B, RUN_START, SWITCH, UNDO, openProposals, openWorkspace, seedSourceRun, suggestFromRun, LOCATION }
  from "./chapter-arrival-harness.ts";
import { askNewVersion, FIRST_PART, ONE, OTHER_PART, P2, PROPOSAL_READ, RECOVERY, ROUTES, THIRD_PART, TWO, cards, click, count, element, open, reroute,
  sentences, suggestOther, useDecisionPage, type Control, type Server, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { editInOtherTab } from "./other-page-lock.ts";
import { BLOCK, CHAPTER, PROJECT } from "./scenario.ts";

// The cards of a Chapter show with its text, from the copy of the page, and its buttons work before the Chapter is open.
useDecisionPage();
afterEach(() => { vi.restoreAllMocks(); });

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
const redo = () => userEvent.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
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
  // The command goes two times in one open.
  workspace.server.unreachableSwitch = 2;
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

// With no read from after the last letter, the copy does not have the letter. The card then shows after the open.
it.each([["a read", [], ["First new.!"]], ["no read", [LIST, PROPOSAL_READ], [null, "First new.!"]]] as const)(
  "shows no earlier text of a candidate at the next click on its Chapter, with %s after the letter of the author", async (_name, held, expected) => {
    const workspace = await open(ONE);
    await expect.poll(() => workspace.server.answered.includes(PROPOSAL_READ)).toBe(true);
    await frames(3);
    for (const read of held) workspace.server.hold(read);
    await userEvent.click(element(".block-proposal-text")!);
    await userEvent.keyboard("{End}!");
    if (held.length === 0) {
      await expect.poll(workspace.saveState).toBe("saved");
      await expect.poll(() => workspace.server.answered.lastIndexOf(PROPOSAL_READ) > workspace.server.answered.lastIndexOf(AUTHOR_EDITS)).toBe(true);
      await frames(3);
    }
    await userEvent.click(workspace.button(CHAPTER_B));
    await workspace.opened("Chapter B");
    const seen = eachFrame(() => workspace.shown().title === "Chapter A" ? [element(".block-proposal-text")?.textContent ?? null] : []);
    await arrives(workspace);
    await opens(workspace);
    await expect.poll(() => element(".block-proposal-text")?.textContent).toBe("First new.!");
    await frames(2);
    expect(seen().flat()).toEqual(expected);
  });

it("keeps the later version of the assistant in the copy when the author changed the version before it", async () => {
  const workspace = await open(ONE, (server) => { Object.assign(server, { undoEdits: true, sessionBases: true, assistance: true }); });
  await userEvent.click(element(".block-proposal-text")!);
  await userEvent.keyboard("{End}!");
  await expect.poll(workspace.saveState).toBe("saved");
  // The new version of the assistant replaces "First new." and keeps the letter.
  await (await askNewVersion(workspace))("Later.");
  await expect.poll(() => element(".block-proposal-text")?.textContent).toBe("Later.!");
  await frames(3);
  await userEvent.click(workspace.button(CHAPTER_B));
  await workspace.opened("Chapter B");
  await arrives(workspace);
  expect([cards(), element(".block-proposal-text")?.textContent]).toEqual([[FIRST], "Later.!"]);
});

it("sends no command from the copy alone when each read of the open fails, and sends the next press after a read", async () => {
  const workspace = await away();
  let lost = true;
  const list = `${LIST}`;
  workspace.server.routes.set(list, () => { throw new TypeError("Failed to fetch"); });
  reroute(workspace.server, PROPOSAL_READ, (before, init) => {
    if (lost) throw new TypeError("Failed to fetch");
    return before(init);
  });
  await userEvent.click(workspace.button(CHAPTER));
  await workspace.opened("Chapter A");
  await expect.poll(() => count(workspace.server.requests, LIST)).toBeGreaterThan(1);
  await frames(5);
  await press("accept");
  await expect.poll(sentences).toEqual(["本次请求未能执行。"]);
  expect([decisions(workspace), cards(), text(workspace)]).toEqual([[], [FIRST], "Base/Second/Third"]);
  lost = false;
  workspace.server.routes.delete(list);
  await press("accept");
  await expect.poll(() => workspace.server.texts[CHAPTER]!.body).toBe("First new.\nSecond\nThird");
});

it("keeps ⇧⌘Z of the earlier Chapter at a press before the open", async () => {
  const workspace = await away();
  await userEvent.click(workspace.editor().querySelector("p")!);
  await userEvent.keyboard("{End}x");
  await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual(["Betax", "saved"]);
  await undo();
  await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual(["Beta", "saved"]);
  await arrives(workspace);
  await press("accept");
  await opens(workspace);
  await expect.poll(() => decisions(workspace)).toEqual([ROUTES.accept]);
  await rests(workspace);
  await userEvent.click(workspace.button(CHAPTER_B));
  await workspace.opened("Chapter B");
  await redo();
  await expect.poll(() => workspace.shown().body).toBe("Betax");
});

it("ends ⇧⌘Z of its own Chapter at a press before the open", async () => {
  const workspace = await open(ONE, (server) => { server.undoEdits = true; });
  await userEvent.click(workspace.editor().querySelectorAll(":scope > p")[2]!);
  await userEvent.keyboard("{End}x");
  await expect.poll(() => [workspace.server.texts[CHAPTER]!.body, workspace.saveState()]).toEqual(["Base\nSecond\nThirdx", "saved"]);
  await undo();
  await expect.poll(() => [workspace.server.texts[CHAPTER]!.body, workspace.saveState()]).toEqual(["Base\nSecond\nThird", "saved"]);
  await expect.poll(() => cards()).toEqual([FIRST]);
  await frames(3);
  await userEvent.click(workspace.button(CHAPTER_B));
  await workspace.opened("Chapter B");
  await arrives(workspace);
  await press("accept");
  await opens(workspace);
  await expect.poll(() => decisions(workspace)).toEqual([ROUTES.accept]);
  await rests(workspace);
  await redo();
  await frames(5);
  expect(text(workspace)).toBe("First new./Second/Third");
});

it("copies a candidate before the open", async () => {
  const [condition] = RECOVERY.condition_refs;
  const workspace = await away({ ...ONE, source_condition: { kind: "proposal_conflict", proposal_conflict_ref: condition }, condition_refs: [condition] });
  const copied = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await arrives(workspace);
  workspace.server.holdsAnswers = (name) => name !== PROPOSAL_READ;
  await click("[data-proposal-copy]");
  await expect.poll(() => [copied.mock.calls, sentences()]).toEqual([[["First new."]], ["已复制候选文字。"]]);
  expect(arriving(workspace)).toBe(true);
});

it("shows the card of a read that the pointer started and the click did not wait for, with one read of the Proposal", async () => {
  const [read, list] = [`GET ${P}/proposals/${P2}`, openProposals(CHAPTER_B)];
  const workspace = await open(ONE, (server) => {
    suggestOther(server, BLOCK, CHAPTER_B);
    server.hold(read);
  });
  workspace.pointer(CHAPTER_B, true);
  workspace.stay();
  await expect.poll(() => [workspace.server.answered.includes(READ_B), workspace.server.isHeld(read)]).toEqual([true, true]);
  const before = count(workspace.server.answered, list);
  workspace.server.holdsAnswers = (name) => ![read, list, SWITCH].includes(name);
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => [workspace.shown().title, count(workspace.server.answered, list)]).toEqual(["Chapter B", before + 1]);
  await frames(3);
  workspace.server.release(read);
  await expect.poll(cards).toEqual([THIRD_ID]);
  expect([arriving(workspace), count(workspace.server.requests, read)]).toEqual([true, 1]);
});

it("keeps the read that the pointer started on one Chapter when the page goes to another one during it", async () => {
  const read = `GET ${P}/proposals/${P2}`;
  const workspace = await open(ONE, (server) => {
    suggestOther(server, BLOCK, CHAPTER_C);
    server.hold(read);
  });
  workspace.pointer(CHAPTER_C, true);
  workspace.stay();
  await expect.poll(() => [workspace.server.answered.includes(`GET ${P}/chapters/${CHAPTER_C}`), workspace.server.isHeld(read)]).toEqual([true, true]);
  await userEvent.click(workspace.button(CHAPTER_B));
  await workspace.opened("Chapter B");
  workspace.server.release(read);
  await expect.poll(() => workspace.server.answered.includes(read)).toBe(true);
  await frames(2);
  workspace.server.holdsAnswers = () => true;
  workspace.button(CHAPTER_C).click();
  await expect.poll(() => [workspace.shown().title, cards()]).toEqual(["Chapter C", [THIRD_ID]]);
  expect([arriving(workspace), count(workspace.server.requests, read)]).toEqual([true, 1]);
});

it("disables the buttons of the cards that ⌘Z of a delete shows, until its answer", async () => {
  const workspace = await open(ONE, (server) => { Object.assign(server, { sessionBases: true, deleteChapter: true, undoEdits: true }); });
  await expect.poll(() => workspace.server.answered.includes(PROPOSAL_READ)).toBe(true);
  await frames(3);
  for (const row of [`[data-chapter-menu="${CHAPTER}"]`, '[data-menu-row="delete"]', "[data-confirm-delete-chapter]"]) await click(row);
  await workspace.opened("Chapter B");
  await expect.poll(() => element("[aria-busy]")).toBeNull();
  workspace.server.hold(UNDO);
  await undo();
  await expect.poll(() => [workspace.server.isHeld(UNDO), workspace.shown().title, cards()]).toEqual([true, "Chapter A", [FIRST]]);
  expect(buttons()).toEqual({ accept: true, reject: true });
  workspace.server.release(UNDO);
  await expect.poll(buttons, { timeout: 5_000 }).toEqual(READY);
  await press("accept");
  await expect.poll(() => workspace.server.texts[CHAPTER]!.body).toBe("First new.\nSecond\nThird");
});

it("shows no card of an earlier list when the list of the Chapter is too long to be complete", async () => {
  const workspace = await away(ONE, suggestOther);
  workspace.server.truncated = true;
  const lists = count(workspace.server.answered, LIST);
  workspace.pointer(CHAPTER, true);
  workspace.stay();
  workspace.pointer(CHAPTER, false);
  await expect.poll(() => count(workspace.server.answered, LIST)).toBeGreaterThan(lists);
  await frames(2);
  await arrives(workspace);
  await frames(3);
  expect(cards()).toEqual([]);
});

it("does a press before the open, and then the delete of another Chapter from the pause after a failed open", async () => {
  const workspace = await away(ONE, (server) => { server.deleteChapter = true; });
  await arrives(workspace);
  await press("accept");
  for (const row of [`[data-chapter-menu="${CHAPTER_C}"]`, '[data-menu-row="delete"]']) await click(row);
  workspace.server.unreachableSwitch = 2;
  workspace.server.releaseAll();
  await expect.poll(() => workspace.server.unreachableSwitch, { interval: 1 }).toBe(0);
  await frames(2);
  element("[data-confirm-delete-chapter]")!.click();
  await frames(2);
  expect([workspace.button(CHAPTER_C), decisions(workspace)]).toEqual([null, []]);
  await expect.poll(() => workspace.server.requests.includes(`DELETE ${P}/chapters/${CHAPTER_C}`), { timeout: 8_000 }).toBe(true);
  await rests(workspace);
  const { requests } = workspace.server;
  expect([decisions(workspace), requests.indexOf(ROUTES.accept) < requests.indexOf(`DELETE ${P}/chapters/${CHAPTER_C}`), text(workspace)])
    .toEqual([[ROUTES.accept], true, RESULT.accept]);
}, 15_000);

it("keeps only the open suggestions of the last read of a Chapter", async () => {
  const workspace = await away(ONE, suggestOther);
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
