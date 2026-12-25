// Issue 2227: the author types during a wait for a Challenge rate limit, and the input of the wait changes nothing. The
// follower group of the wait goes to the Server after the first group applied, and the Server gives `no_effect`.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { readJournalSnapshot, rebuildPendingProjection, validateJournalSnapshot } from "../../src/local-edit-journal.ts";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { CHAPTER_B, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER } from "./scenario.ts";

useArrivalWorkspace();

// The controlled clock gives each input its time, so the batches do not depend on the speed of the host.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-08-15T08:00:00.000Z"));
});
afterEach(() => { vi.useRealTimers(); });

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
/** One batch of input during the wait: `text`, and then a Backspace for each character when `removed`. */
type Batch = { text: string; removed?: boolean };

const writer = (server: Workspace["server"]) => { Object.assign(server, { sessionBases: true, acceptEdits: true }); };
const screen = (workspace: Workspace) => ({ ...workspace.ready(), state: workspace.saveState(),
  failure: workspace.failure() });
/** Chapter A with the text `body`, saved and editable, with no failure. */
const shown = (body: string) => ({ title: "Chapter A", body, editable: true, state: "saved", failure: "" });
/** A time after the batch idle time, so the next input starts a new batch. */
const pause = () => { vi.setSystemTime(Date.now() + 1_000); };

/** Runs the idle timers of the batches until the Server has `count` Author Edits and the tab settles. */
async function submitted(workspace: Workspace, count: number) {
  await expect.poll(() => { workspace.runIdle(); return workspace.server.editRequests.length; }, { timeout: 10_000 })
    .toBe(count);
  await expect.poll(() => {
    workspace.runIdle();
    return ["saved", "needs_attention"].includes(workspace.saveState() ?? "");
  }, { timeout: 10_000 }).toBe(true);
}

/**
 * The steps of the issue: the first Challenge has a rate limit, and the author types "!?". During the wait the author
 * types each batch of `batches`, and the wait ends. The first group applies, and each batch is a follower group. Input
 * that waits goes on in one group, so a load between two batches starts the group of the second one (#2579).
 */
async function waitInput(batches: Batch[]) {
  const workspace = await openWorkspace(writer);
  workspace.stopIdle();
  workspace.server.limited = true;
  await workspace.typeAtEnd("!?", CHAPTER);
  await expect.poll(() => { workspace.runIdle(); return workspace.waits.length; }, { timeout: 10_000 }).toBe(1);
  let records = 1;
  for (const [index, { text, removed }] of batches.entries()) {
    if (index > 0) {
      await workspace.reload();
      await expect.poll(() => workspace.ready().editable).toBe(true);
    }
    pause();
    await workspace.typeAtEnd(text, CHAPTER);
    if (removed === true) await applyTrustedInput({ operation: "backspace" });
    records += removed === true ? 2 : 1;
    await expect.poll(async () => (await readJournalSnapshot(workspace.workspace())).records.length,
      { timeout: 10_000 }).toBe(records);
  }
  workspace.waits[0]!();
  await submitted(workspace, 1 + batches.length);
  return workspace;
}

/** Types "y", and then "z" in a second batch, at the end of Chapter A, and gives the screen after each batch. */
async function typeTwoBatches(workspace: Workspace) {
  const screens = [];
  for (const text of ["y", "z"]) {
    pause();
    const requests = workspace.server.editRequests.length + 1;
    await workspace.typeAtEnd(text, CHAPTER);
    await submitted(workspace, requests);
    screens.push(screen(workspace));
  }
  return screens;
}

// "Not known" 1 of the issue: the source of the proof for a follower.
it("gives a no_effect follower the text of the result of the group that it follows and the head of the base before it",
  async () => {
    const workspace = await waitInput([{ text: "x", removed: true }]);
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

it("resolves a no_effect follower group by its checkpoint while the projection base is another Chapter", async () => {
  const workspace = await waitInput([{ text: "x", removed: true }]);
  const current = workspace.workspace();
  const read = await validateJournalSnapshot(current, await readJournalSnapshot(current));
  // A Proposal location of another Chapter writes a new base to the same partition, so the records stay.
  const other = { ...current, session: { ...current.session, base_snapshot: { ...current.session.base_snapshot,
    snapshot_id: "018f0000-0000-7001-8000-000000000c0c", chapter_id: CHAPTER_B,
    target_refs: [`manuscript:${CHAPTER_B}`] } } };
  const projection = await rebuildPendingProjection(other, read);

  expect([projection.save_state, projection.unsettled_intent_count]).toEqual(["saved", 0]);
}, 60_000);

// Each sequence of batches during the wait ends with a saved tab that accepts input, also after a reload. The later
// sequences come from the review of PR 2244.
const sequences: { name: string; batches: Batch[]; effects: string[]; body: string }[] = [
  { name: "a no_effect follower group", batches: [{ text: "x", removed: true }],
    effects: ["applied", "no_effect"], body: "Base!?" },
  { name: "a no_effect batch after another follower batch", batches: [{ text: "w" }, { text: "x", removed: true }],
    effects: ["applied", "applied", "no_effect"], body: "Base!?w" },
  { name: "a follower batch after a no_effect batch", batches: [{ text: "x", removed: true }, { text: "w" }],
    effects: ["applied", "no_effect", "applied"], body: "Base!?w" },
  { name: "two no_effect follower batches", batches: [{ text: "x", removed: true }, { text: "w", removed: true }],
    effects: ["applied", "no_effect", "no_effect"], body: "Base!?" },
];

const effects = async (workspace: Workspace) => (await readJournalSnapshot(workspace.workspace())).groups.map((group) =>
  group.settlement.kind === "zero_authority_receipt_settled" ? group.settlement.effect.kind
    : group.settlement.kind === "applied_receipt_settled" ? "applied" : group.settlement.kind);

for (const { name, batches, effects: expected, body } of sequences) {
  it(`accepts input after ${name} of a Challenge wait, with no attention`, async () => {
    const workspace = await waitInput(batches);
    const settled = { screen: screen(workspace), effects: await effects(workspace) };
    const typed = await typeTwoBatches(workspace);

    expect({ settled, typed }).toEqual({ settled: { screen: shown(body), effects: expected },
      typed: [shown(`${body}y`), shown(`${body}yz`)] });
  }, 60_000);

  it(`accepts input after a reload that follows ${name} of a Challenge wait`, async () => {
    const workspace = await waitInput(batches);
    await workspace.reload();
    await expect.poll(() => workspace.ready().title).toBe("Chapter A");
    await submitted(workspace, 1 + batches.length);
    const reloaded = screen(workspace);
    const typed = await typeTwoBatches(workspace);

    expect({ reloaded, typed }).toEqual({ reloaded: shown(body), typed: [shown(`${body}y`), shown(`${body}yz`)] });
  }, 60_000);
}
