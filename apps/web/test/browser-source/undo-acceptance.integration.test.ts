import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { CANDIDATE_WAITS_FOR_CHAPTER } from "../../src/block-proposal-decoration.ts";
import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, CHAPTER_B, P, PROPOSAL, SESSION_READ, UNDO, openWorkspace }
  from "./chapter-arrival-harness.ts";
import { acceptanceAnswer } from "./decision-answer-fixture.ts";
import { FIRST_PART, ONE, OTHER_PART, PROPOSAL_READ, ROUTES, SECOND, SESSION, THIRD, TWO, cards, click, keyOf, lostAnswer, reroute,
  suggest, useDecisionPage, type Inspect, type Workspace } from "./decision-page.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";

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
  // The answer moves neither the caret, which is at the end of the change, nor the card.
  const place = () => {
    const { anchorNode, anchorOffset, isCollapsed } = getSelection()!;
    const { top, height } = document.querySelector(".block-proposal")!.getBoundingClientRect();
    return [anchorNode?.textContent, anchorOffset, isCollapsed, top, height];
  };
  const during = place();
  expect(during.slice(0, 3)).toEqual(["Base", 4, true]);
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), serverText(workspace), buttons(), workspace.saveState(), workspace.footer()])
    .toEqual([OLD, OLD, READY, "saved", ""]);
  expect(place()).toEqual(during);
  // 接受 of the card does it again.
  await accepted(workspace);
  expect(count(workspace, UNDO)).toBe(1);
});

it.each(["is applied", "changes nothing"])("keeps the letters of the wait when the undo %s", async (result) => {
  const workspace = await start();
  await accepted(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await end(2);
  await userEvent.keyboard("ab{Enter}c");
  expect([body(workspace), cards()]).toEqual([`${OLD}ab\nc`, PART]);
  // A paragraph with a candidate takes no input.
  await end(0);
  await userEvent.keyboard("x");
  expect(body(workspace)).toBe(`${OLD}ab\nc`);
  await end(1);
  if (result === "changes nothing") workspace.server.act("barrier");
  workspace.server.release(UNDO);
  const text = `${result === "is applied" ? OLD : NEW}ab\nc`;
  await expect.poll(() => [body(workspace), serverText(workspace), workspace.saveState(), workspace.shown().editable])
    .toEqual([text, text, "saved", true]);
  expect([cards(), workspace.shown().alert]).toEqual(result === "is applied" ? [PART, undefined]
    : [[], "这次没有撤销，请稍后再试。"]);
  expect(count(workspace, AUTHOR_EDITS)).toBeGreaterThan(0);
});

it("shows the earlier text at ⌘Z before the answer of 接受, and sends the undo after it", async () => {
  const workspace = await start();
  workspace.server.holdAnswer(ROUTES.accept);
  await click("[data-proposal-accept]");
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
  expect([cards(), document.querySelector("[data-accepted-text]")?.textContent]).toEqual([[], "First new."]);
  workspace.server.holdAnswer(UNDO);
  const seen = () => [document.querySelector("[data-accepted-text]"), body(workspace), cards(), buttons()];
  expect(await frameOfUndo(seen)).toEqual([null, OLD, PART, WAITING]);
  expect(count(workspace, UNDO)).toBe(0);
  // Each frame from here to the end has the earlier text.
  const frames: unknown[] = [];
  let watches = true;
  const watch = () => {
    if (!watches) return;
    frames.push(JSON.stringify([seen()[0], body(workspace), cards()]));
    requestAnimationFrame(watch);
  };
  watch();
  workspace.server.release(ROUTES.accept);
  await heldUndo(workspace);
  workspace.server.release(UNDO);
  await expect.poll(() => [serverText(workspace), buttons(), workspace.saveState()]).toEqual([OLD, READY, "saved"]);
  watches = false;
  expect([...new Set(frames)]).toEqual([JSON.stringify([null, OLD, PART])]);
  expect([count(workspace, UNDO), workspace.shown().alert]).toEqual([1, undefined]);
});

it("sends no undo when the Server does not apply the 接受 that ⌘Z took back", async () => {
  let refuses = true;
  const workspace = await start(ONE, (server) => {
    reroute(server, ROUTES.accept, async (before, init) => refuses ? jsonResponse(await acceptanceAnswer(String(init?.body),
      keyOf(init), SESSION, PROPOSAL, { kind: "refused", reason: "not_eligible" })) : before(init));
  });
  workspace.server.hold(ROUTES.accept);
  await click("[data-proposal-accept]");
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
  await undo();
  await expect.poll(() => [cards(), buttons()]).toEqual([PART, WAITING]);
  workspace.server.release(ROUTES.accept);
  await expect.poll(() => [body(workspace), buttons(), workspace.shown().editable]).toEqual([OLD, READY, true]);
  expect(count(workspace, UNDO)).toBe(0);
  // The wish is gone: the next 接受 stays.
  refuses = false;
  await accepted(workspace);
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
  await expect.poll(() => buttons()).toEqual(WAITING);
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

it("ends the undo of a 接受 whose result is not known, and the retry gives the accepted text", async () => {
  const workspace = await start();
  let lost = true;
  reroute(workspace.server, ROUTES.accept, (before, init) => lost ? lostAnswer() : before(init));
  workspace.server.hold(ROUTES.accept);
  await click("[data-proposal-accept]");
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
  await undo();
  await expect.poll(() => cards()).toEqual(PART);
  workspace.server.release(ROUTES.accept);
  const retry = () => [...document.querySelectorAll("button")].find((button) => button.textContent === "重试接受");
  await expect.poll(retry).toBeDefined();
  expect(document.querySelector("[data-accepted-text]")).toBeNull();
  lost = false;
  await userEvent.click(retry()!);
  await expect.poll(() => [body(workspace), cards(), workspace.saveState(), workspace.shown().editable])
    .toEqual([NEW, [], "saved", true]);
  expect(count(workspace, UNDO)).toBe(0);
});

it("goes on with the letters and with the steps before the 接受 at each press", async () => {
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
  // A letter of the wait, and its undo.
  await end(1);
  await userEvent.keyboard("w");
  expect(await frameOfUndo(() => body(workspace))).toBe(`${OLD}p`);
  expect(await frameOfUndo(() => body(workspace))).toBe(OLD);
  await redo();
  expect(body(workspace)).toBe(`${OLD}p`);
  await undo();
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), serverText(workspace), buttons(), workspace.saveState()])
    .toEqual([OLD, OLD, READY, "saved"]);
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
  // ⇧⌘Z takes the press that waits for the rename away, and leaves the letter from before it.
  await end(2);
  await userEvent.keyboard("w");
  await undo();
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

it.each(["is applied", "changes nothing"])("keeps an open composition when the undo %s", async (result) => {
  // The composition is before the card, so its place in the text of the editor is known.
  const workspace = await start({ ...ONE, operations: [OTHER_PART] });
  const [old, now] = ["Second\nThird", "Second new.\nThird"];
  await accepted(workspace, `Base\n${now}`);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await end(0);
  await applyImeComposition({ text: "ni", replacementStart: 4, replacementEnd: 4, selectionStart: 2, selectionEnd: 2 });
  if (result === "changes nothing") workspace.server.act("barrier");
  const answered = workspace.server.answered.length;
  workspace.server.release(UNDO);
  await expect.poll(() => workspace.server.answered.slice(answered)).toContain(
    result === "is applied" ? SESSION_READ : UNDO);
  expect(body(workspace)).toBe(`Baseni\n${old}`);
  await applyTrustedInput({ operation: "insert_text", text: "你" });
  const text = `Base你\n${result === "is applied" ? old : now}`;
  await expect.poll(() => [body(workspace), serverText(workspace), workspace.saveState()]).toEqual([text, text, "saved"]);
  expect(workspace.shown().alert).toBe(result === "is applied" ? undefined : UNCHANGED);
});

it("shows the letters of the wait as input that is not saved when the undo has no known result", async () => {
  const workspace = await start();
  await accepted(workspace);
  workspace.server.hold(UNDO);
  workspace.server.undoEdits = false;
  workspace.server.routes.set(UNDO, lostAnswer);
  await undo();
  await heldUndo(workspace);
  await end(2);
  await userEvent.keyboard("ab");
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), workspace.saveState(), workspace.shown().editable, cards()])
    .toEqual([NEW, "needs_attention", false, []]);
  expect(document.querySelector("[data-arrival-notice]")?.textContent).toContain("Thirdab");
});

it("opens the later Revision of another tab with the letters of the wait", async () => {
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
  server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await end(2);
  await userEvent.keyboard("ab");
  expect(body(workspace)).toBe(`${OLD}ab`);
  server.release(UNDO);
  await expect.poll(() => [body(workspace), serverText(workspace), workspace.saveState(), workspace.shown().editable])
    .toEqual(["Later.\nSecond\nThirdab", "Later.\nSecond\nThirdab", "saved", true]);
});

it("shows the other Chapter at a click during the wait, and the switch waits for the undo and the letters", async () => {
  const workspace = await start();
  await accepted(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await end(2);
  await userEvent.keyboard("ab");
  workspace.pointer(CHAPTER_B, true);
  workspace.stay();
  await expect.poll(() => workspace.stayTimers(CHAPTER_B)).toBe(0);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => workspace.shown().title).toBe("Chapter B");
  expect(workspace.server.isHeld(UNDO)).toBe(true);
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable, serverText(workspace)])
    .toEqual(["Chapter B", false, true, `${OLD}ab`]);
  expect(document.querySelector("[data-arrival-notice]")).toBeNull();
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
  workspace.server.holdAnswer(ROUTES.accept);
  await click("[data-proposal-accept]");
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
  await undo();
  await more();
  expect([body(workspace), cards()]).toEqual([`${OLD}p`, PART]);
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
  workspace.server.holdAnswer(ROUTES.accept);
  await click("[data-proposal-accept]");
  await expect.poll(() => workspace.server.isHeld(ROUTES.accept)).toBe(true);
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
  const frames = new Set<string>();
  let watches = true;
  const watch = () => {
    if (!watches) return;
    frames.add(JSON.stringify([body(workspace), cards(), buttons().map(([name]) => name)]));
    requestAnimationFrame(watch);
  };
  watch();
  workspace.server.release(UNDO);
  await expect.poll(() => [proposals(), buttons()]).toEqual([[P2], READY]);
  watches = false;
  expect([...frames]).toEqual([JSON.stringify([OLD, PART, ["接受", "拒绝"]])]);
});

it("does nothing at a press on another card during the wait, and refuses a letter in it with a sentence", async () => {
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
  await expect.poll(() => document.querySelector(card(FIRST_PART))?.textContent).toContain(CANDIDATE_WAITS_FOR_CHAPTER);
  expect(text()).toBe("First new.");
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), buttons(), workspace.saveState(), text(), count(workspace, AUTHOR_EDITS)])
    .toEqual([OLD, [...READY, ...READY], "saved", "First new.", 0]);
});

it("exports after the undo and the letters of the wait", async () => {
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
  await end(2);
  await userEvent.keyboard("ab");
  await click("[data-export-entry]");
  await click("[data-export-start]");
  await expect.poll(() => document.body.textContent).toContain("正在导出…");
  expect(exported).toEqual([]);
  workspace.server.release(UNDO);
  await expect.poll(() => exported[0]).toBe(`${OLD}ab`);
});

it("shows no earlier text at ⌘Z when a 拒绝 came after the 接受", async () => {
  const workspace = await start({ ...TWO, bundle_policy: "independent" });
  await click("[data-proposal-accept]");
  await expect.poll(() => [cards(), body(workspace), workspace.saveState(), workspace.shown().editable])
    .toEqual([[OTHER_PART.operation_id], NEW, "saved", true]);
  await click("[data-proposal-reject]");
  await expect.poll(() => [cards(), workspace.saveState(), workspace.shown().editable]).toEqual([[], "saved", true]);
  expect(await frameOfUndo(() => [body(workspace), cards()])).toEqual([NEW, []]);
  await expect.poll(() => workspace.shown().alert).toBe("无法继续撤销：更早的操作不能撤销。");
  expect([body(workspace), cards()]).toEqual([NEW, []]);
});
