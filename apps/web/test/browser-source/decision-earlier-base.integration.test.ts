import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { releaseEditorSession } from "../../src/editor-session-lock.ts";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { CHAPTER_B, P, SWITCH } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, READY, RECOVERY, ROUTES, THIRD, TWO, buttons, cards, click, keyOf, lostAnswer, open, page, reroute,
  sends, useDecisionPage, type Control, type Workspace } from "./decision-page.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";

// Issue 2562, row 13: a load finds a decision with no known result, and another tab saved a later Revision. The page
// opens at the base of its Editor Session, and only the retry of the decision settles it.

useDecisionPage();
const CONTROLS = ["accept", "reject", "withdraw"] as const;
const RETRY = { accept: "重试接受", reject: "重试拒绝", withdraw: "重试撤回" };
const PROJECT_READ = `GET ${P}`;
const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** The author decided, and the answer did not arrive. `received`: the Server applied the decision. */
async function lost(control: Control, received: boolean, fields: object = ONE) {
  const workspace = await open(control === "withdraw" ? { ...fields, ...RECOVERY } : fields,
    (server) => { server.sessionBases = true; });
  const { server } = workspace;
  let body = "";
  let loses = true;
  reroute(server, ROUTES[control], async (before, init) => {
    if (!loses) return before(init);
    body = String(init?.body);
    if (received) await before(init);
    return lostAnswer();
  });
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => buttons(RETRY[control], "status line").length).toBe(1);
  return { workspace, body: () => body, find: () => { loses = false; } };
}
/** Another tab saves `text` in the last paragraph. */
function elsewhere({ server }: Workspace, text = "Third elsewhere") {
  const blocks = server.texts[CHAPTER]!.blocks!.map((block) => block.manuscript_block_id === THIRD ? { ...block, text } : block);
  server.editElsewhere(CHAPTER);
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: blocks.map((block) => block.text).join("\n") };
}
const retry = (control: Control) => userEvent.click(buttons(RETRY[control], "status line")[0]!);
/** The page with the open decision: the text of the base of its Session, and the retry. */
const waits = (workspace: Workspace, control: Control) => ({ title: workspace.shown().title, body: workspace.shown().body,
  editable: workspace.shown().editable, retry: buttons(RETRY[control], "status line").length });
const waiting = (control: Control, first = "Base") => ({ title: "Chapter A", body: `${first}\nSecond\nThird`,
  editable: control === "withdraw", retry: 1 });
/** Types in the second paragraph. The Server gets the text beside the text of the other tab. */
async function saves(workspace: Workspace, first: string) {
  await expect.poll(() => page(workspace)).toEqual(READY);
  await applyTrustedInput({ operation: "click_block_end", block: 1 });
  await userEvent.keyboard("w");
  const text = `${first}\nSecondw\nThird elsewhere`;
  await expect.poll(() => workspace.server.texts[CHAPTER]!.body, { timeout: 5_000 }).toBe(text);
  await expect.poll(() => [workspace.shown().body, page(workspace)]).toEqual([text, READY]);
}

it.each(CONTROLS.flatMap((control) => [[control, "did not get", false], [control, "applied", true]] as const))(
  "shows the retry of %s that the Server %s, and the retry gives a page that takes input", async (control, _place, received) => {
    const { workspace, find } = await lost(control, received);
    elsewhere(workspace);
    find();
    const first = control === "accept" ? "First new." : "Base";
    // An applied Acceptance moved the base of its Session.
    const shown = waiting(control, received ? first : "Base");
    await workspace.reload();
    await expect.poll(() => waits(workspace, control)).toEqual(shown);
    // Also at each later load.
    await workspace.reload();
    await expect.poll(() => waits(workspace, control)).toEqual(shown);
    if (control !== "withdraw") {
      await userEvent.click(workspace.button(CHAPTER_B));
      await expect.poll(() => workspace.shown().alert).toBe("无法切换章节：请先重试未确认的操作。");
    }
    await retry(control);
    // A Rejection and a Withdrawal that the Server did not get have a conflict with the later Revision.
    if (!received && control !== "accept") {
      await expect.poll(() => [cards(), workspace.shown().body])
        .toEqual([[FIRST_PART.operation_id], "Base\nSecond\nThird elsewhere"]);
      await expect.poll(() => document.querySelector(`[data-proposal-${control}]:not(:disabled)`)).not.toBeNull();
      return expect(page(workspace)).toEqual(READY);
    }
    await saves(workspace, first);
    expect(cards()).toEqual([]);
    await userEvent.click(workspace.button(CHAPTER_B));
    await expect.poll(() => [workspace.shown().title, page(workspace)]).toEqual(["Chapter B", READY]);
  });

it.each(CONTROLS)("shows the retry of %s in a new tab after the author closed the tab", async (control) => {
  const { workspace, find } = await lost(control, false);
  elsewhere(workspace);
  find();
  for (const id of workspace.server.sessionIds()) releaseEditorSession(id);
  sessionStorage.clear();
  await workspace.reload();
  await expect.poll(() => waits(workspace, control)).toEqual(waiting(control));
  expect(workspace.server.sessionIds().length).toBe(1);
});

it.each(CONTROLS)("opens the Chapter of %s when another tab set Chapter B current, and sends no command", async (control) => {
  const { workspace, find } = await lost(control, false);
  elsewhere(workspace);
  workspace.server.moveTo(CHAPTER_B);
  find();
  await workspace.reload();
  await expect.poll(() => waits(workspace, control)).toEqual(waiting(control));
  expect(sends(workspace, SWITCH)).toBe(0);
});

// Another tab accepted the same candidate, so the page has an open Acceptance of an applied Operation that it does not
// show. It opens again one time, and not again and again.
it.each([["one part", ONE], ["one of two parts", TWO]] as const)("opens again at most one time when another tab accepted %s", async (_name, fields) => {
  const { workspace, body, find } = await lost("accept", false, fields);
  const { server } = workspace;
  find();
  await server.routes.get(ROUTES.accept)!({ headers: { "idempotency-key": "018f0000-0000-7001-8000-000000256209" },
    body: body().replace(server.sessionIds()[0]!, "018f0000-0000-7001-8000-000000256208") });
  const from = server.requests.length;
  await workspace.reload();
  await expect.poll(() => waits(workspace, "accept")).toEqual(waiting("accept"));
  await pause(1_500);
  expect(server.requests.slice(from).filter((name) => name === PROJECT_READ).length).toBeLessThanOrEqual(2);
  expect(waits(workspace, "accept")).toEqual(waiting("accept"));
  await retry("accept");
  await expect.poll(() => [workspace.shown().body, page(workspace)]).toEqual(["First new.\nSecond\nThird", READY]);
});

it.each(CONTROLS)("ends %s whose Challenge ended, and the page takes input", async (control) => {
  const { workspace, find } = await lost(control, false);
  elsewhere(workspace);
  find();
  await workspace.reload();
  await expect.poll(() => waits(workspace, control)).toEqual(waiting(control));
  let refuses = true;
  const keys: string[] = [];
  reroute(workspace.server, ROUTES[control], (before, init) => {
    keys.push(keyOf(init));
    if (!refuses) return before(init);
    refuses = false;
    return jsonResponse({ schema_id: "storyos.problem.v1", code: "challenge_invalid", message: "No." }, 422);
  });
  await retry(control);
  if (control === "withdraw") {
    // A Withdrawal keeps its record, with a new key, so the author sends it again.
    await expect.poll(() => keys.length).toBe(1);
    await expect.poll(() => waits(workspace, control)).toEqual(waiting(control));
    await retry(control);
    await expect.poll(() => new Set(keys).size).toBe(2);
  }
  // A Rejection does not open the Project again, so its text catches up at the next save, as in each tab.
  await expect.poll(() => [workspace.shown().body, page(workspace), cards()])
    .toEqual([`Base\nSecond\nThird${control === "reject" ? "" : " elsewhere"}`, READY, [FIRST_PART.operation_id]]);
  if (control === "reject") await saves(workspace, "Base");
});

it.each([false, true])("keeps the text beside an open Withdrawal, and the retry saves it: applied %s", async (received) => {
  const { workspace, find } = await lost("withdraw", received);
  elsewhere(workspace);
  await workspace.reload();
  await expect.poll(() => waits(workspace, "withdraw")).toEqual(waiting("withdraw"));
  await applyTrustedInput({ operation: "click_block_end", block: 1 });
  await userEvent.keyboard("w");
  await expect.poll(workspace.saveState, { timeout: 5_000 }).toBe("needs_attention");
  await workspace.reload();
  await expect.poll(() => [workspace.shown().body, buttons(RETRY.withdraw, "status line").length])
    .toEqual(["Base\nSecondw\nThird", 1]);
  find();
  await retry("withdraw");
  const text = "Base\nSecondw\nThird elsewhere";
  await expect.poll(() => [workspace.server.texts[CHAPTER]!.body, workspace.shown().body, page(workspace)],
    { timeout: 5_000 }).toEqual([text, text, READY]);
});
