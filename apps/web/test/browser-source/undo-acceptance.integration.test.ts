import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { CANDIDATE_WAITS_FOR_CHAPTER } from "../../src/block-proposal-decoration.ts";
import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, PROPOSAL, RETURN_C, RUN, SWITCH, UNDO, VOLUME, openProposals, openWorkspace, seedRun }
  from "./chapter-arrival-harness.ts";
import { acceptanceAnswer } from "./decision-answer-fixture.ts";
import { FIRST_PART, ONE, OTHER_PART, PROPOSAL_READ, ROUTES, SECOND, SESSION, THIRD, TWO, cards, click, keyOf, lostAnswer, reroute,
  suggest, useDecisionPage, type Inspect, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { BLOCK, CHAPTER, createBrowserScenario, jsonResponse } from "./scenario.ts";

// Issue 2577, slice 3: ⌘Z after 接受 shows the earlier text and the card at the press, and the Server follows.
useDecisionPage();

const RENAME_B = `PATCH ${P}/chapters/${CHAPTER_B}`;
const UNCHANGED = "这次没有撤销，请稍后再试。";
const redo = () => userEvent.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
const undo = () => userEvent.keyboard("{Meta>}z{/Meta}");
const end = (block: number) => applyTrustedInput({ operation: "click_block_end", block });
const body = (workspace: Workspace) => workspace.shown().body;
const serverText = (workspace: Workspace) => workspace.server.texts[CHAPTER]!.body;
const count = ({ server }: Workspace, name: string) => server.requests.filter((item) => item === name).length;
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>(".proposal-actions button")]
  .map((button) => [button.textContent, button.disabled]);
const WAITING = [["接受", true], ["拒绝", true]];
const READY = [["接受", false], ["拒绝", false]];
const PART = [FIRST_PART.operation_id];
const OLD = "Base\nSecond\nThird";
const NEW = "First new.\nSecond\nThird";

async function start(fields: object = ONE, prepare: (server: Workspace["server"]) => void = () => {}) {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, undoEdits: true });
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: OLD, blocks: [[BLOCK, "Base"], [SECOND, "Second"],
      [THIRD, "Third"]].map(([id, text]) => ({ manuscript_block_id: id!, text: text! })) };
    suggest(server, fields);
    prepare(server);
  });
  await expect.poll(() => [buttons().length > 0, buttons().every(([, disabled]) => !disabled)]).toEqual([true, true]);
  return workspace;
}
async function accepted(workspace: Workspace, text = NEW) {
  await click("[data-proposal-accept]");
  await expect.poll(() => [cards(), body(workspace), workspace.saveState(), workspace.shown().editable])
    .toEqual([[], text, "saved", true]);
}
/** The page in the first frame after the press of Z. */
async function frameOfUndo<Seen>(seen: () => Seen) {
  const frame = new Promise<Seen>((resolve) => {
    const pressed = ({ key }: KeyboardEvent) => {
      if (key.toLowerCase() !== "z") return;
      window.removeEventListener("keydown", pressed, true);
      requestAnimationFrame(() => { resolve(seen()); });
    };
    window.addEventListener("keydown", pressed, true);
  });
  await undo();
  return frame;
}
/** What each frame shows until the call of the result. */
function eachFrame(seen: () => unknown) {
  const kinds = new Set<string>();
  let watches = true;
  const watch = () => {
    if (!watches) return;
    kinds.add(JSON.stringify(seen()));
    requestAnimationFrame(watch);
  };
  watch();
  return () => {
    watches = false;
    return [...kinds].map((frame) => JSON.parse(frame) as unknown);
  };
}
const heldUndo = async (workspace: Workspace) => {
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
};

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
])("does nothing at %s from ⌘Z to its answer", async (_name, input) => {
  const workspace = await start();
  await accepted(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  expect(workspace.shown().editable).toBe(false);
  await end(2);
  await input();
  expect([body(workspace), cards(), document.querySelector("[data-manuscript-editor] h3")]).toEqual([OLD, PART, null]);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), serverText(workspace), buttons(), workspace.saveState()])
    .toEqual([OLD, OLD, READY, "saved"]);
  expect([count(workspace, AUTHOR_EDITS), workspace.shown().alert]).toEqual([0, undefined]);
  // The same input has its effect now.
  await end(2);
  await input();
  await expect.poll(() => [count(workspace, AUTHOR_EDITS), workspace.saveState()]).toEqual([1, "saved"]);
});

it("takes input in the frame of the answer, before the reads of the candidates end", async () => {
  const workspace = await start();
  await accepted(workspace);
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
  expect(count(workspace, UNDO)).toBe(1);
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
/** The candidate came from a Run of this page, so an editor part takes no input until it read the Proposal. */
const fromRun = (server: Workspace["server"]) => {
  const { outcome } = RETURN_C;
  seedRun(server, CHAPTER, [{ ...RETURN_C, chapter_id: CHAPTER, candidate_text: FIRST_PART.candidate_text,
    outcome: { ...outcome, operation_id: FIRST_PART.operation_id } }]);
  // The Run is the source of the Proposal.
  const source = "018f0000-0000-7001-8000-000000000472";
  for (const key of Object.keys(sessionStorage)) {
    sessionStorage.setItem(key, sessionStorage.getItem(key)!.replaceAll(RUN, source));
  }
  server.run = { ...server.run!, run_id: source };
};
/** Releases the held answer of 接受, and holds the first reads of the new editor part until the call of the result. */
async function heldReads({ server }: Workspace) {
  const reads = [openProposals(CHAPTER), PROPOSAL_READ];
  for (const name of reads) server.hold(name);
  server.release(ROUTES.accept);
  await expect.poll(() => reads.map(server.isHeld)).toEqual([true, true]);
  return () => { for (const name of reads) server.release(name); };
}
const ACCEPTED = (workspace: Workspace) => [document.querySelector("[data-accepted-text]")?.textContent, cards()];

it.each([["the list", () => {}], ["a Run of this page", fromRun]] as const)(
  "does ⌘Z during 接受 after its result, with a candidate from %s", async (_name, prepare) => {
  const workspace = await start(ONE, prepare);
  await heldAccept(workspace);
  workspace.server.holdAnswer(UNDO);
  // The press changes nothing on the page, and no Author Undo goes.
  expect(await frameOfUndo(() => ACCEPTED(workspace))).toEqual(["First new.", []]);
  expect(ACCEPTED(workspace)).toEqual(["First new.", []]);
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
  "does %s of the time between the answer of 接受 and the input of the new editor part", async (_name, presses, text) => {
  const workspace = await start(ONE, fromRun);
  await end(2);
  await userEvent.keyboard("p");
  await expect.poll(() => [serverText(workspace), workspace.saveState()]).toEqual([`${OLD}p`, "saved"]);
  await heldAccept(workspace);
  const readsAnswer = await heldReads(workspace);
  expect([body(workspace), workspace.shown().editable]).toEqual([`${NEW}p`, false]);
  for (let press = 0; press < presses; press += 1) await undo();
  expect([body(workspace), count(workspace, UNDO)]).toEqual([`${NEW}p`, 0]);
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
  "ends the undo of a 接受 with no known result, with a candidate from %s, and its retry stays", async (_name, prepare) => {
  const workspace = await start(ONE, prepare);
  let lost = true;
  reroute(workspace.server, ROUTES.accept, (before, init) => lost ? lostAnswer() : before(init));
  await heldAccept(workspace, false);
  await undo();
  workspace.server.release(ROUTES.accept);
  const retry = () => [...document.querySelectorAll("button")].find((button) => button.textContent === "重试接受");
  await expect.poll(retry).toBeDefined();
  expect(document.querySelector("[data-accepted-text]")).toBeNull();
  lost = false;
  await userEvent.click(retry()!);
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

it("does ⌘Z during 重试接受 after its result", async () => {
  const workspace = await start();
  let lost = true;
  reroute(workspace.server, ROUTES.accept, (before, init) => lost ? lostAnswer() : before(init));
  await click("[data-proposal-accept]");
  const retry = () => [...document.querySelectorAll("button")].find((button) => button.textContent === "重试接受");
  await expect.poll(retry).toBeDefined();
  lost = false;
  workspace.server.holdAnswer(ROUTES.accept);
  await userEvent.click(retry()!);
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
  await undo();
  expect(count(workspace, UNDO)).toBe(0);
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => [body(workspace), serverText(workspace), buttons(), workspace.saveState(), count(workspace, UNDO)])
    .toEqual([OLD, OLD, READY, "saved", 1]);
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
  expect(await frameOfUndo(() => body(workspace))).toBe(`${OLD}p`);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), serverText(workspace), buttons(), workspace.saveState()])
    .toEqual([OLD, OLD, READY, "saved"]);
  expect([count(workspace, UNDO), workspace.shown().alert]).toEqual([1, undefined]);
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

it("takes the rename before the 接受 back with a second press, after the answer", async () => {
  const workspace = await start();
  await click(`[data-chapter-menu="${CHAPTER_B}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard("{End}!{Enter}");
  await expect.poll(() => [workspace.server.answered.includes(RENAME_B), workspace.button(CHAPTER_B).textContent])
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
  expect([body(workspace), workspace.button(CHAPTER_B).textContent]).toEqual([OLD, "Chapter B!"]);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), workspace.button(CHAPTER_B).textContent, buttons(), workspace.footer()])
    .toEqual([OLD, "Chapter B", READY, ""]);
  expect(count(workspace, UNDO)).toBe(2);
});

it("shows the accepted text when the undo has no known result", async () => {
  const workspace = await start();
  await accepted(workspace);
  workspace.server.hold(UNDO);
  workspace.server.undoEdits = false;
  workspace.server.routes.set(UNDO, lostAnswer);
  await undo();
  await heldUndo(workspace);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), workspace.saveState(), workspace.shown().editable, cards()])
    .toEqual([NEW, "needs_attention", false, []]);
});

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
    return { ...undoFixture, receipt: { ...undoFixture.receipt, result: "conflicted", author_action_sequence: null,
      authoritative_commit_ids: [], authoritative_revision_ids: [] }, effect: { kind: "conflicted", reason: "wrong_target_head" } };
  };
  await undo();
  await expect.poll(() => [body(workspace), workspace.saveState(), workspace.shown().editable])
    .toEqual(["Later.\nSecond\nThird", "saved", true]);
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

it("does no press of ⌘Z of the wait after a click on another Chapter", async () => {
  const workspace = await start(ONE, fromRun);
  await heldAccept(workspace);
  const readsAnswer = await heldReads(workspace);
  await undo();
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready()]).toEqual(["Chapter B", false]);
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable])
    .toEqual(["Chapter A", false, true]);
  readsAnswer();
  await frames(5);
  expect([body(workspace), count(workspace, UNDO)]).toEqual([NEW, 0]);
});

const titles = () => [...document.querySelectorAll("[data-chapter-title]")].map((item) => item.textContent);
const row = async (chapterId: string, name: string) => {
  await click(`[data-chapter-menu="${chapterId}"]`);
  await click(`[data-menu-row="${name}"]`);
};
it.each<[string, () => Promise<unknown>, string, string[]]>([
  ["the move of a Chapter", () => row(CHAPTER_B, "up"), RENAME_B, ["Chapter B", "Chapter A", "Chapter C"]],
  ["the rename of a Chapter", async () => {
    await row(CHAPTER_B, "rename");
    await userEvent.keyboard("{End}!{Enter}");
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
  await row(CHAPTER_B, "up");
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.server.answered.includes(RENAME_B), buttons()]).toEqual([true, READY]);
  await frames(5);
  expect([titles(), count(workspace, UNDO)]).toEqual([["Chapter B", "Chapter A", "Chapter C"], 1]);
  await undo();
  await expect.poll(titles).toEqual(["Chapter A", "Chapter B", "Chapter C"]);
  expect([body(workspace), cards(), count(workspace, UNDO)]).toEqual([OLD, PART, 2]);
});

it("has no record after a reload, and waits as before", async () => {
  const workspace = await start();
  await accepted(workspace);
  await workspace.reload();
  await expect.poll(() => workspace.shown().editable).toBe(true);
  await end(0);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  expect([body(workspace), cards(), workspace.footer()]).toEqual([NEW, [], "正在撤销…"]);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), buttons(), workspace.footer()]).toEqual([OLD, READY, ""]);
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

const P2 = "018f0000-0000-7001-8000-000000257771";
/** The list of the Chapter has the Proposal `P2` with the Operation `operation` from now on. */
function listOther(server: Workspace["server"], operation: object) {
  server.listedProposal = P2;
  server.lists[CHAPTER] ??= "018f0000-0000-7001-8000-000000257772";
  const read = server.routes.get(PROPOSAL_READ)!;
  server.routes.set(`GET ${P}/proposals/${P2}`, async () => {
    const answer = await (await read(undefined) as Response).json() as { proposal: Inspect };
    return jsonResponse({ ...answer, proposal: { ...answer.proposal, proposal_id: P2, closure: "open",
      revision_id: server.lists[CHAPTER]!, operations: [operation] } });
  });
}
const proposals = () => [...document.querySelectorAll(".block-proposal")].map((card) => card.getAttribute("data-proposal-id"));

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

it("does nothing at a press on another card and at a letter in it from ⌘Z to the end of the reads", async () => {
  const workspace = await start({ ...TWO, bundle_policy: "independent" });
  const card = ({ operation_id: id }: typeof FIRST_PART, inside = "") =>
    `.block-proposal[data-proposal-operation-id="${id}"] ${inside}`;
  await click(card(OTHER_PART, "[data-proposal-accept]"));
  await expect.poll(() => [cards(), body(workspace), workspace.saveState(), workspace.shown().editable])
    .toEqual([PART, "Base\nSecond new.\nThird", "saved", true]);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  for (const button of document.querySelectorAll<HTMLElement>(card(FIRST_PART, "button"))) button.click();
  expect([count(workspace, ROUTES.accept), count(workspace, ROUTES.reject)]).toEqual([1, 0]);
  const text = () => document.querySelector(card(FIRST_PART, ".block-proposal-text"))?.textContent;
  await userEvent.click(document.querySelector(card(FIRST_PART, ".block-proposal-text"))!);
  await userEvent.keyboard("{End}y");
  expect(text()).toBe("First new.");
  const list = openProposals(CHAPTER);
  workspace.server.hold(list);
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.server.isHeld(list), workspace.shown().editable]).toEqual([true, true]);
  await userEvent.click(document.querySelector(card(FIRST_PART, ".block-proposal-text"))!);
  await userEvent.keyboard("{End}y");
  await expect.poll(() => document.querySelector(card(FIRST_PART))?.textContent).toContain(CANDIDATE_WAITS_FOR_CHAPTER);
  expect(text()).toBe("First new.");
  workspace.server.release(list);
  await expect.poll(() => [body(workspace), buttons(), workspace.saveState(), text(), count(workspace, AUTHOR_EDITS)])
    .toEqual([OLD, [...READY, ...READY], "saved", "First new.", 0]);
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

it("takes a 拒绝 back through the Server at ⌘Z, and the 接受 before it at the next one", async () => {
  const workspace = await start({ ...TWO, bundle_policy: "independent" });
  await click("[data-proposal-accept]");
  await expect.poll(() => [cards(), body(workspace), workspace.saveState(), workspace.shown().editable])
    .toEqual([[OTHER_PART.operation_id], NEW, "saved", true]);
  await click("[data-proposal-reject]");
  await expect.poll(() => [cards(), workspace.saveState(), workspace.shown().editable]).toEqual([[], "saved", true]);
  workspace.server.holdAnswer(UNDO);
  expect(await frameOfUndo(() => [body(workspace), cards()])).toEqual([NEW, []]);
  await heldUndo(workspace);
  await expect.poll(() => workspace.footer()).toBe("正在撤销…");
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), cards(), buttons(), workspace.saveState(), workspace.footer()])
    .toEqual([NEW, [OTHER_PART.operation_id], READY, "saved", ""]);
  await undo();
  await expect.poll(() => [body(workspace), cards(), workspace.saveState(), workspace.shown().alert])
    .toEqual([OLD, TWO_PARTS, "saved", undefined]);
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
const TWO_PARTS = [FIRST_PART.operation_id, OTHER_PART.operation_id];

it("takes two Acceptances and the letter before them back with three presses before the first answer", async () => {
  const workspace = await twoAccepted();
  workspace.server.hold(UNDO);
  for (let press = 0; press < 3; press += 1) await undo();
  await heldUndo(workspace);
  expect([body(workspace), cards()]).toEqual(["First new.\nSecond\nThirdp", [OTHER_PART.operation_id]]);
  workspace.server.hold(UNDO);
  workspace.server.release(UNDO);
  // The next waiting press takes the first Acceptance back, and the last one waits for its answer.
  await expect.poll(() => [workspace.server.isHeld(UNDO), body(workspace), cards()]).toEqual([true, `${OLD}p`, TWO_PARTS]);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), serverText(workspace), cards(), buttons(), workspace.saveState()])
    .toEqual([OLD, OLD, TWO_PARTS, [...READY, ...READY], "saved"]);
  expect([count(workspace, UNDO), workspace.shown().alert]).toEqual([2, undefined]);
});

/** Holds each write and each read of the Acceptance records of the Journal until the call of the result. */
async function holdJournal() {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(createBrowserScenario().journalName);
    request.onsuccess = () => { resolve(request.result); };
    request.onerror = () => { reject(request.error!); };
  });
  let holds = true;
  await new Promise<void>((resolve) => {
    const store = database.transaction(["intents"], "readwrite").objectStore("intents");
    const again = () => {
      resolve();
      if (holds) store.count().onsuccess = again;
    };
    store.count().onsuccess = again;
  });
  return () => { holds = false; };
}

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
  // The page has the new Proposal, and its check in the Journal waits.
  const release = await holdJournal();
  workspace.server.release(read);
  await expect.poll(() => first().getAttribute("data-proposal-id")).toBe("018f0000-0000-7001-8000-000000257801");
  expect([...first().querySelectorAll("button")].map((button) => [button.textContent, button.disabled])).toEqual(WAITING);
  release();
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
