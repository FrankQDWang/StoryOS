import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, UNDO, openWorkspace } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, ROUTES, SECOND, THIRD, cards, click, suggest, useDecisionPage, type Workspace }
  from "./decision-page.ts";
import { BLOCK, CHAPTER } from "./scenario.ts";

// Issue 2577, slice 3: ⌘Z after 接受 shows the earlier text and the card at the press, and the Server follows.
useDecisionPage();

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

async function start(fields: object = ONE) {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, undoEdits: true });
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: OLD, blocks: [[BLOCK, "Base"], [SECOND, "Second"],
      [THIRD, "Third"]].map(([id, text]) => ({ manuscript_block_id: id!, text: text! })) };
    suggest(server, fields);
  });
  await expect.poll(() => buttons()).toEqual(READY);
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
  workspace.server.release(UNDO);
  await expect.poll(() => [body(workspace), serverText(workspace), buttons(), workspace.saveState(), workspace.footer()])
    .toEqual([OLD, OLD, READY, "saved", ""]);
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
  // Each frame from here to the end has the earlier text.
  const frames: unknown[] = [];
  let watches = true;
  const watch = () => { frames.push(JSON.stringify([seen()[0], body(workspace), cards()])); if (watches) requestAnimationFrame(watch); };
  watch();
  workspace.server.release(ROUTES.accept);
  await heldUndo(workspace);
  workspace.server.release(UNDO);
  await expect.poll(() => [serverText(workspace), buttons(), workspace.saveState()]).toEqual([OLD, READY, "saved"]);
  watches = false;
  expect([...new Set(frames)]).toEqual([JSON.stringify([null, OLD, PART])]);
  expect([count(workspace, UNDO), workspace.shown().alert]).toEqual([1, undefined]);
});
