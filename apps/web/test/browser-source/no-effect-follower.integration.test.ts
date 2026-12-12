// Issue 2227: the author types during a wait for a Challenge rate limit, and the input of the wait changes nothing. The
// follower group of the wait goes to the Server after the first group applied, and the Server gives `no_effect`.
import { expect, it } from "vitest";

import { AUTHOR_EDIT_BATCH_IDLE_MS, readJournalSnapshot } from "../../src/local-edit-journal.ts";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER } from "./scenario.ts";

useArrivalWorkspace();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;

const writer = (server: Workspace["server"]) => { Object.assign(server, { sessionBases: true, acceptEdits: true }); };
const settles = (workspace: Workspace) => expect.poll(() =>
  ["saved", "needs_attention"].includes(workspace.saveState() ?? ""), { timeout: 10_000 }).toBe(true);
const screen = (workspace: Workspace) => ({ ...workspace.ready(), state: workspace.saveState(),
  failure: workspace.failure() });
/** Chapter A with the text `body`, saved and editable, with no failure. */
const shown = (body: string) => ({ title: "Chapter A", body, editable: true, state: "saved", failure: "" });

/**
 * The steps of the issue: the first Challenge has a rate limit, the author types "!?", and during the wait types "x"
 * and removes it again. The wait ends, the first group applies, and the follower group gets `no_effect`. Each text of
 * `batches` is a follower batch of its own before "x", after a pause longer than the batch idle time.
 */
async function noEffectFollower(batches: string[] = []) {
  const workspace = await openWorkspace(writer);
  workspace.server.limited = true;
  await workspace.typeAtEnd("!?", CHAPTER);
  await expect.poll(() => workspace.waits.length, { timeout: 10_000 }).toBe(1);
  for (const text of batches) {
    await workspace.typeAtEnd(text, CHAPTER);
    await new Promise((resolve) => setTimeout(resolve, AUTHOR_EDIT_BATCH_IDLE_MS + 150));
  }
  await workspace.typeAtEnd("x", CHAPTER);
  await applyTrustedInput({ operation: "backspace" });
  await expect.poll(async () => (await readJournalSnapshot(workspace.workspace())).records.length, { timeout: 10_000 })
    .toBe(3 + batches.length);
  workspace.waits[0]!();
  await expect.poll(() => workspace.server.editRequests.length, { timeout: 10_000 }).toBe(2 + batches.length);
  await settles(workspace);
  return workspace;
}

/**
 * Types "y", and then "z" in a second batch, at the end of Chapter A. After each batch the Server has its request, and
 * the screen is given when the tab is saved. The second batch comes after the group of the first batch applied.
 */
async function typeTwoBatches(workspace: Workspace) {
  const screens = [];
  for (const text of ["y", "z"]) {
    const requests = workspace.server.editRequests.length + 1;
    await workspace.typeAtEnd(text, CHAPTER);
    await expect.poll(() => workspace.server.editRequests.length, { timeout: 10_000 }).toBe(requests);
    await settles(workspace);
    screens.push(screen(workspace));
  }
  return screens;
}

// "Not known" 1 of the issue: the source of the proof for a follower.
it("gives a no_effect follower the text of the result of the group that it follows and the head of the base before it",
  async () => {
    const workspace = await noEffectFollower();
    const journal = await readJournalSnapshot(workspace.workspace());
    const [first, follower] = journal.groups;
    const recordAt = (sequence: number) => journal.records.find((record) => record.local_intent_sequence === sequence)!;
    const chain = journal.payloadChains.find((item) =>
      item.payload_chain_id === recordAt(follower!.covered_sequence_range.last).payload_chain_ref)!;
    const firstReceipt = first!.settlement.kind === "applied_receipt_settled" ? first!.settlement.receipt : undefined;

    expect({
      first: [first!.covered_sequence_range, first!.settlement.kind, first!.frozen_request_body.chapter_id],
      follower: [follower!.covered_sequence_range, follower!.settlement.kind === "zero_authority_receipt_settled"
        ? follower!.settlement.effect : follower!.settlement.kind],
      follows: recordAt(2).follows_submission_group?.journal_submission_group_id === first!.journal_submission_group_id,
      ownChain: recordAt(1).payload_chain_ref !== chain.payload_chain_id,
      checkpoint: { text: chain.checkpoint_ref.materialized_payload, heads: chain.checkpoint_ref.source_heads,
        snapshot: chain.checkpoint_ref.source_snapshot_id === recordAt(1).base_snapshot_id },
      expected: follower!.frozen_request_body.expected_authoritative_revision_id,
    }).toEqual({
      first: [{ first: 1, last: 1 }, "applied_receipt_settled", CHAPTER],
      follower: [{ first: 2, last: 3 }, { kind: "no_effect", reason: "content_unchanged" }],
      follows: true,
      ownChain: true,
      checkpoint: { text: "Base!?", heads: [first!.frozen_request_body.expected_authoritative_revision_id],
        snapshot: true },
      expected: firstReceipt!.resulting_heads[0],
    });
    expect(firstReceipt!.resulting_heads).not.toEqual(chain.checkpoint_ref.source_heads);
  }, 60_000);

it("accepts input after a no_effect follower group of a Challenge wait, with no attention", async () => {
  const workspace = await noEffectFollower();
  const settled = screen(workspace);
  const typed = await typeTwoBatches(workspace);

  expect({ settled, typed }).toEqual({ settled: shown("Base!?"), typed: [shown("Base!?y"), shown("Base!?yz")] });
}, 60_000);

it("accepts input after a reload that follows a no_effect follower group of a Challenge wait", async () => {
  const workspace = await noEffectFollower();
  await workspace.reload();
  await expect.poll(() => workspace.ready().title).toBe("Chapter A");
  await settles(workspace);
  const reloaded = screen(workspace);
  const typed = await typeTwoBatches(workspace);

  expect({ reloaded, typed }).toEqual({ reloaded: shown("Base!?"), typed: [shown("Base!?y"), shown("Base!?yz")] });
}, 60_000);

// The review of PR 2244: each follower batch names the first group, but it follows the group just before it.
it("accepts input after a no_effect follower batch that comes after another follower batch of a Challenge wait",
  async () => {
    const workspace = await noEffectFollower(["w"]);
    const settled = screen(workspace);
    const groups = (await readJournalSnapshot(workspace.workspace())).groups.map((group) =>
      [group.covered_sequence_range, group.settlement.kind]);
    const typed = await typeTwoBatches(workspace);

    expect({ groups, settled, typed }).toEqual({
      groups: [[{ first: 1, last: 1 }, "applied_receipt_settled"], [{ first: 2, last: 2 }, "applied_receipt_settled"],
        [{ first: 3, last: 4 }, "zero_authority_receipt_settled"]],
      settled: shown("Base!?w"), typed: [shown("Base!?wy"), shown("Base!?wyz")] });
  }, 60_000);

it("accepts input after a reload that follows a no_effect follower batch after another follower batch", async () => {
  const workspace = await noEffectFollower(["w"]);
  await workspace.reload();
  await expect.poll(() => workspace.ready().title).toBe("Chapter A");
  await settles(workspace);
  const reloaded = screen(workspace);
  const typed = await typeTwoBatches(workspace);

  expect({ reloaded, typed }).toEqual({ reloaded: shown("Base!?w"), typed: [shown("Base!?wy"), shown("Base!?wyz")] });
}, 60_000);
