import { page as browserPage, userEvent } from "vitest/browser";
import { afterAll, beforeAll, expect, it } from "vitest";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, CHAPTER_B } from "./chapter-arrival-harness.ts";
import { ONE, READY, ROUTES, cards, click, open, page, sends, takesInput, useDecisionPage, type Workspace } from "./decision-page.ts";
import { BLOCK, CHAPTER } from "./scenario.ts";

// Issue 2569: the author types a letter and deletes it, so nothing changed, and then accepts a candidate of another
// paragraph. The Acceptance moves the Chapter to a later Revision, and an ordinary editor goes on.

useDecisionPage();
const { innerWidth: width, innerHeight: height } = window;
beforeAll(async () => { await browserPage.viewport(1_200, 860); });
afterAll(async () => { await browserPage.viewport(width, height); });

const shown = (workspace: Workspace) => ({ ...page(workspace), body: workspace.shown().body, cards: cards().length });

/** A letter and its deletion in the text, and with `candidate` also in the candidate before it. Then the Acceptance. */
async function unchangedAndAccepted(candidate = false) {
  const workspace = await open(ONE, (server) => { server.sessionBases = true; });
  if (candidate) {
    await userEvent.click(document.querySelector(".block-proposal-text")!);
    await userEvent.keyboard("{End}x{Backspace}");
  }
  await applyTrustedInput({ operation: "click_block_end", block: 1 });
  await userEvent.keyboard("w{Backspace}");
  await expect.poll(workspace.saveState).toBe("saved");
  await click("[data-proposal-accept]");
  await expect.poll(() => shown(workspace)).toEqual({ ...READY, body: "First new.\nSecond\nThird", cards: 0 });
  await expect.poll(() => workspace.server.answered.includes(ROUTES.accept)).toBe(true);
  expect(sends(workspace, AUTHOR_EDITS)).toBe(0);
  return workspace;
}

it("goes on after a letter, its deletion, and the Acceptance of a candidate of another paragraph", async () => {
  const workspace = await unchangedAndAccepted();
  await workspace.reload();
  await expect.poll(() => shown(workspace)).toEqual({ ...READY, body: "First new.\nSecond\nThird", cards: 0 });
  await takesInput(workspace);
  expect(workspace.server.texts[CHAPTER]!.body).toBe("First new.\nSecond\nThirdw");
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.shown().title, page(workspace)]).toEqual(["Chapter B", READY]);
});

it("keeps the later text of another tab after two inputs with no change and an Acceptance", async () => {
  const workspace = await unchangedAndAccepted(true);
  const { server } = workspace;
  const blocks = server.texts[CHAPTER]!.blocks!.map((block) => block.manuscript_block_id === BLOCK
    ? { ...block, text: "First elsewhere" } : block);
  server.editElsewhere(CHAPTER);
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: "First elsewhere\nSecond\nThird" };
  await workspace.reload();
  await expect.poll(() => shown(workspace)).toEqual({ ...READY, body: "First elsewhere\nSecond\nThird", cards: 0 });
  // The next save has only the next letter.
  await takesInput(workspace);
  expect(server.texts[CHAPTER]!.body).toBe("First elsewhere\nSecond\nThirdw");
});
