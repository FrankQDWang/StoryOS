import { page as browserPage, userEvent } from "vitest/browser";
import { afterAll, beforeAll, expect, it } from "vitest";

import { digestApplyAuthorEdit } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, CHAPTER_B, SWITCH, asksToStay, openWorkspace, suggestBlockEdit, useArrivalWorkspace }
  from "./chapter-arrival-harness.ts";
import { BLOCK, CHAPTER, createAppliedAuthorEditResponse, jsonResponse } from "./scenario.ts";

// Row 1 of issue 2569: a letter in a candidate text and its deletion are one save, and the Server answers that nothing
// changed. An ordinary editor is then as before the letter.

useArrivalWorkspace();
// The candidate text has one line, so End puts the caret at its end.
const { innerWidth: width, innerHeight: height } = window;
beforeAll(async () => { await browserPage.viewport(1_200, 860); });
afterAll(async () => { await browserPage.viewport(width, height); });

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Edit = { proposal_target?: object; expected_authoritative_revision_id: string;
  author_edit_units: { normalized_primitives: { from: number; to: number; text: string }[] }[] };
const OPERATION = proposalFixture.proposal.operations[0]!;
const CANDIDATE = OPERATION.candidate_text;
const candidate = () => document.querySelector<HTMLElement>(".block-proposal-text");
const SECOND = "018f0000-0000-7001-8000-0000000000b2";
const buttons = () => [...document.querySelectorAll("button")].map(({ textContent }) => textContent ?? "")
  .filter((text) => text.includes("接受") || text.includes("拒绝"));
const page = (workspace: Workspace) => ({ save: workspace.saveState(), editable: workspace.shown().editable,
  candidate: candidate()?.textContent, buttons: buttons() });
const saved = (text: string) => ({ save: "saved", editable: true, candidate: text, buttons: ["接受", "拒绝"] });

/**
 * Opens Chapter A with one candidate. The Server takes each edit of the candidate as
 * crates/storyos-core/src/lib.rs (`apply_author_edit_body`) does: the same text has no effect, and another text is the
 * next Revision of the Proposal. `answers` gets each result.
 */
async function open() {
  const answers: string[] = [];
  let text = CANDIDATE;
  const hold: { wait?: Promise<void> } = {};
  const workspace = await openWorkspace((server) => {
    server.sessionBases = true;
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: "Base\nSecond", blocks: [
      { manuscript_block_id: BLOCK, text: "Base" }, { manuscript_block_id: SECOND, text: "Second" }] };
    suggestBlockEdit(server);
    server.routes.set(AUTHOR_EDITS, async (init) => {
      const request = JSON.parse(String(init?.body)) as Edit;
      if (request.proposal_target === undefined) throw new Error("unexpected edit of the Chapter text");
      const head = request.expected_authoritative_revision_id;
      const answer = createAppliedAuthorEditResponse({ request: request as never, priorRevisionId: head,
        commandDigest: await digestApplyAuthorEdit(request as never),
        idempotencyKey: new Headers(init?.headers).get("idempotency-key")! });
      const next = request.author_edit_units.flatMap((unit) => unit.normalized_primitives).reduce((value, primitive) =>
        `${value.slice(0, primitive.from)}${primitive.text}${value.slice(primitive.to)}`, text);
      const kept = { ...answer.receipt, prior_heads: [head], resulting_heads: [head], authoritative_revision_ids: [],
        authoritative_commit_ids: [] };
      const response = { ...answer, schema_id: "storyos.command.apply-author-edit.response.v3", editor_session_state: null };
      const unchanged = next === text;
      answers.push(unchanged ? "no effect" : next);
      await hold.wait;
      if (unchanged) {
        return jsonResponse({ ...response, effect: { kind: "no_effect", reason: "content_unchanged" },
          receipt: { ...kept, result: "no_effect", author_action_sequence: null } });
      }
      text = next;
      const revision = `018f0000-0000-7001-8000-00000025690${answers.length}`;
      suggestBlockEdit(server, { revision_id: revision, candidate_text: text,
        operations: [{ ...OPERATION, manuscript_block_id: BLOCK, candidate_text: text }] });
      server.lists[CHAPTER] = revision;
      return jsonResponse({ ...response, effect: { kind: "proposal_revised", proposal_revision_id: revision,
        author_action_sequence: "1" }, receipt: { ...kept, result: "proposal_revised",
        proposal_revision_ids: [revision], author_action_sequence: "1" } });
    });
  });
  await expect.poll(() => page(workspace)).toEqual(saved(CANDIDATE));
  return { workspace, answers, hold };
}
/** Presses `keys` at the end of the candidate text. */
async function press(keys: string) {
  await userEvent.click(candidate()!);
  await userEvent.keyboard(`{End}${keys}`);
}

it("is as before after a letter and its deletion in a candidate, and saves the next letter", async () => {
  const { workspace, answers } = await open();
  await press("x{Backspace}");
  await expect.poll(() => answers).toEqual(["no effect"]);
  await expect.poll(() => page(workspace)).toEqual(saved(CANDIDATE));
  await press("y");
  await expect.poll(() => answers).toEqual(["no effect", `${CANDIDATE}y`]);
  await expect.poll(() => page(workspace)).toEqual(saved(`${CANDIDATE}y`));
});

it("is as before after a reload that follows the letter and its deletion", async () => {
  const { workspace, answers } = await open();
  await press("x{Backspace}");
  await expect.poll(() => answers).toEqual(["no effect"]);
  await expect.poll(() => page(workspace)).toEqual(saved(CANDIDATE));
  await workspace.reload();
  await expect.poll(() => page(workspace)).toEqual(saved(CANDIDATE));
  await press("y");
  await expect.poll(() => page(workspace)).toEqual(saved(`${CANDIDATE}y`));
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.shown().title, workspace.saveState()]).toEqual(["Chapter B", "saved"]);
  workspace.server.routes.delete(AUTHOR_EDITS);
  workspace.server.acceptEdits = true;
  await workspace.typeAtEnd("z");
  await expect.poll(() => [workspace.shown().body, workspace.saveState(), workspace.server.texts[CHAPTER_B]!.body])
    .toEqual(["Betaz", "saved", "Betaz"]);
});

it("saves a letter that comes while the save with no change waits for its answer", async () => {
  const { workspace, answers, hold } = await open();
  let release!: () => void;
  hold.wait = new Promise((resolve) => { release = resolve; });
  await press("x{Backspace}");
  await expect.poll(() => answers).toEqual(["no effect"]);
  await press("y");
  await expect.poll(() => candidate()?.textContent).toBe(`${CANDIDATE}y`);
  release();
  await expect.poll(() => answers).toEqual(["no effect", `${CANDIDATE}y`]);
  await expect.poll(() => page(workspace)).toEqual(saved(`${CANDIDATE}y`));
  await workspace.reload();
  await expect.poll(() => page(workspace)).toEqual(saved(`${CANDIDATE}y`));
});

it("follows another tab to its Chapter after a save with no change, because no input waits here", async () => {
  const { workspace, answers } = await open();
  await press("x{Backspace}");
  await expect.poll(() => answers).toEqual(["no effect"]);
  await expect.poll(() => workspace.saveState()).toBe("saved");
  workspace.server.moveTo(CHAPTER_B);
  await workspace.reload();
  await expect.poll(() => [workspace.shown().title, workspace.saveState()]).toEqual(["Chapter B", "saved"]);
  expect(workspace.server.requests).not.toContain(SWITCH);
});

it("keeps a letter that came during a save with no change on the later text of another tab", async () => {
  const { workspace, answers, hold } = await open();
  let release!: () => void;
  hold.wait = new Promise((resolve) => { release = resolve; });
  await press("x{Backspace}");
  await expect.poll(() => answers).toEqual(["no effect"]);
  // The save of the letter does not start, so only the browser has the letter.
  workspace.stopIdle();
  await applyTrustedInput({ operation: "click_block_end", block: 1 });
  await userEvent.keyboard("w");
  await expect.poll(() => [workspace.shown().body, asksToStay()]).toEqual(["Base\nSecondw", false]);
  const { server } = workspace;
  release();
  await expect.poll(() => server.answered.includes(AUTHOR_EDITS)).toBe(true);
  server.acceptEdits = true;
  server.editElsewhere(CHAPTER);
  server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: "Base elsewhere\nSecond", blocks: [
    { manuscript_block_id: BLOCK, text: "Base elsewhere" }, { manuscript_block_id: SECOND, text: "Second" }] };
  workspace.stopIdle(false);
  await workspace.reload();
  await expect.poll(() => [workspace.shown().body, workspace.shown().editable])
    .toEqual(["Base elsewhere\nSecondw", true]);
});
