import { page as browserPage, userEvent } from "vitest/browser";
import { afterAll, beforeAll, expect, it } from "vitest";

import { digestApplyAuthorEdit } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, CHAPTER_B } from "./chapter-arrival-harness.ts";
import { ONE, READY, cards, click, open, page, takesInput, useDecisionPage, type Workspace } from "./decision-page.ts";
import { BLOCK, CHAPTER, createAppliedAuthorEditResponse, jsonResponse } from "./scenario.ts";

// Issue 2569: the author types a letter and deletes it, so the Server answers that nothing changed, and then accepts a
// candidate of another paragraph. The Acceptance moves the Chapter to a later Revision, and an ordinary editor goes on.

useDecisionPage();
const { innerWidth: width, innerHeight: height } = window;
beforeAll(async () => { await browserPage.viewport(1_200, 860); });
afterAll(async () => { await browserPage.viewport(width, height); });

const shown = (workspace: Workspace) => ({ ...page(workspace), body: workspace.shown().body, cards: cards().length });

/**
 * Opens Chapter A with a candidate for its first paragraph. Until the Acceptance, each save is a letter and its deletion,
 * so the Server answers as `apply_author_edit_body` of crates/storyos-core/src/lib.rs does for the same text. The answer
 * of a candidate save waits until `release`.
 */
async function openUnchanged() {
  const saves: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const workspace = await open(ONE, (server) => {
    server.sessionBases = true;
    server.acceptEdits = false;
    server.routes.set(AUTHOR_EDITS, async (init) => {
      const request = JSON.parse(String(init?.body)) as { proposal_target?: object;
        expected_authoritative_revision_id: string; author_edit_units: { normalized_primitives: { from: number; to: number;
          text: string }[] }[] };
      const texts = request.author_edit_units.flatMap((unit) => unit.normalized_primitives).map((item) => item.text);
      if (texts.join() !== "x," && texts.join() !== "w,") throw new Error(`unexpected save: ${JSON.stringify(texts)}`);
      saves.push(request.proposal_target === undefined ? "Chapter" : "candidate");
      if (request.proposal_target !== undefined) await held;
      const head = request.expected_authoritative_revision_id;
      const answer = createAppliedAuthorEditResponse({ request: request as never, priorRevisionId: head,
        commandDigest: await digestApplyAuthorEdit(request as never),
        idempotencyKey: new Headers(init?.headers).get("idempotency-key")! });
      return jsonResponse({ ...answer, schema_id: "storyos.command.apply-author-edit.response.v3", editor_session_state: null,
        effect: { kind: "no_effect", reason: "content_unchanged" }, receipt: { ...answer.receipt, result: "no_effect",
          prior_heads: [head], resulting_heads: [head], authoritative_revision_ids: [], authoritative_commit_ids: [],
          author_action_sequence: null } });
    });
  });
  const accept = async () => {
    workspace.server.acceptEdits = true;
    await click("[data-proposal-accept]");
    await expect.poll(() => shown(workspace)).toEqual({ ...READY, body: "First new.\nSecond\nThird", cards: 0 });
  };
  return { workspace, saves, release, accept };
}
async function typeAndDelete() {
  await applyTrustedInput({ operation: "click_block_end", block: 1 });
  await userEvent.keyboard("w{Backspace}");
}

it("goes on after a letter, its deletion, and the Acceptance of a candidate of another paragraph", async () => {
  const { workspace, saves, accept } = await openUnchanged();
  await typeAndDelete();
  await expect.poll(() => saves).toEqual(["Chapter"]);
  await expect.poll(workspace.saveState).toBe("saved");
  await accept();
  await workspace.reload();
  await expect.poll(() => shown(workspace)).toEqual({ ...READY, body: "First new.\nSecond\nThird", cards: 0 });
  await takesInput(workspace);
  expect(workspace.server.texts[CHAPTER]!.body).toBe("First new.\nSecond\nThirdw");
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.shown().title, page(workspace)]).toEqual(["Chapter B", READY]);
});

it("keeps the later text of another tab after two saves with no change and an Acceptance", async () => {
  const { workspace, saves, release, accept } = await openUnchanged();
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  await userEvent.keyboard("{End}x{Backspace}");
  await expect.poll(() => saves).toEqual(["candidate"]);
  // This save follows the candidate save, so its records stay active in each Chapter until it settles.
  await typeAndDelete();
  release();
  await expect.poll(() => saves).toEqual(["candidate", "Chapter"]);
  await expect.poll(workspace.saveState).toBe("saved");
  await accept();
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
