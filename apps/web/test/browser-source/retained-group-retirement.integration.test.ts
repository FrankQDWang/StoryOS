// Acceptance tests of issue 1775: a group whose local recovery the author kept leaves the working set (ADR 0036).
import { expect, it } from "vitest";

import type { EditorWorkspace } from "../../src/editor-types.ts";
import { journalHasOpenWork, readJournalSnapshot, validateJournalSnapshot } from "../../src/local-edit-journal.ts";
import { readLocalRecovery, type LocalRecoveryMaterial } from "../../src/local-edit-recovery.ts";
import { MAX_WORKING_JOURNAL_ITEMS } from "../../src/journal-working-set.ts";
import { recoveryPrefix } from "../../src/local-recovery-record.ts";
import { uuidV7 } from "../../src/client-identity.ts";
import { openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { requestResult } from "./scenario.ts";

useArrivalWorkspace();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Row = Record<string, unknown> & { working_set_partition_id?: string };

/** The working set of the one Journal partition, and the settlement of each group that left it. */
async function journalState(workspace: EditorWorkspace) {
  const transaction = workspace.database.transaction(["intents", "submission_groups"]);
  const [records, groups] = await Promise.all(["intents", "submission_groups"].map((store) =>
    requestResult(transaction.objectStore(store).getAll()))) as [Row[], Row[]];
  const working = groups.filter((group) => group.working_set_partition_id !== undefined);
  const label = (group: Row) => {
    const range = group.covered_sequence_range as { first: number; last: number };
    const settlement = group.settlement as { kind: string; effect?: { kind: string } };
    return `${range.first}-${range.last}:${settlement.effect?.kind ?? settlement.kind}`;
  };
  return { records: records.filter((record) => record.working_set_partition_id !== undefined).length,
    groups: working.length, uncollected: working.filter((group) =>
      (group.payload_collection as { kind?: string } | undefined)?.kind !== "collected").map(label),
    left: groups.filter((group) => group.working_set_partition_id === undefined).map(label) };
}

/**
 * Types batches of `size` "x". The group of each batch saves before the next batch. Gives the count of records in the
 * working set after the first input of each batch.
 */
async function typeBatches(workspace: Workspace, batches: number, size: number) {
  const afterFirst: number[] = [];
  const stored = async () => (await journalState(workspace.workspace())).records;
  for (let batch = 0; batch < batches; batch += 1) {
    const all = async () => requestResult(workspace.workspace().database.transaction("intents")
      .objectStore("intents").count());
    const before = await all();
    await workspace.typeAtEnd("x");
    await expect.poll(all).not.toBe(before);
    afterFirst.push(await stored());
    for (let input = 1; input < size; input += 1) await workspace.typeAtEnd("x");
    await expect.poll(() => [workspace.saveState(),
      workspace.page().querySelector("[data-save-state]")?.getAttribute("data-unsettled-intent-count")])
      .toEqual(["saved", "0"]);
  }
  return afterFirst;
}

const recoveryTexts = (workspace: Workspace) =>
  [...workspace.page().querySelectorAll("[data-local-recovery-text]")].map((item) => item.textContent);

/** The result of each reader of the retained row, and if its group is in the working set. */
async function readers(workspace: EditorWorkspace) {
  const snapshot = await validateJournalSnapshot(workspace, await readJournalSnapshot(workspace));
  const read = await readLocalRecovery(workspace);
  const kept = read[0]?.disposition === "retained_for_manual_reentry" ? read[0].group.journal_submission_group_id : "";
  return { validated: snapshot.localRecovery, read,
    working: snapshot.groups.some((group) => group.journal_submission_group_id === kept) };
}

/** Writes each change of the retained row in turn, runs `read`, and writes the row back. Gives each result of `read`. */
async function withChangedRows(workspace: EditorWorkspace, read: () => Promise<unknown>, list = changes) {
  const results: unknown[] = [];
  for (const change of list) results.push(await withChangedRow(workspace, change, read));
  return results;
}

/** The rows as the recovery list gives them: one paragraph of the bound text, and no stored block. */
const listed = (rows: LocalRecoveryMaterial[] | undefined) => (rows ?? []).map((row) =>
  ({ ...row, blocks: [{ manuscript_block_id: "journal-checkpoint", block_kind: "paragraph", text: row.text }] }));

/** Writes `change` of the retained row, runs `read`, and writes the row back. Gives the result or the failure of `read`. */
async function withChangedRow(workspace: EditorWorkspace, change: (row: LocalRecoveryMaterial) => LocalRecoveryMaterial,
  read: () => Promise<unknown>) {
  const store = () => workspace.database.transaction("metadata", "readwrite").objectStore("metadata");
  const prefix = `${recoveryPrefix}${workspace.partition.journal_partition_id}:`;
  const [row] = await requestResult(store().getAll(IDBKeyRange.bound(prefix, `${prefix}￿`))) as
    { key: string; value: LocalRecoveryMaterial }[];
  await requestResult(store().put({ key: row!.key, value: change(row!.value) }));
  try {
    return await read().then((value) => value, (error: Error) => error.message);
  } finally {
    await requestResult(store().put(row!));
  }
}

/** Writes a copy of the retained row under the key of another group, runs `read`, and removes the copy. */
async function withCopiedRow(workspace: EditorWorkspace, read: () => Promise<unknown>) {
  const store = () => workspace.database.transaction("metadata", "readwrite").objectStore("metadata");
  const prefix = `${recoveryPrefix}${workspace.partition.journal_partition_id}:`;
  const [row] = await requestResult(store().getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`))) as { value: unknown }[];
  const key = `${prefix}${uuidV7(crypto)}`;
  await requestResult(store().put({ key, value: row!.value }));
  try {
    return await read().then(() => "no failure", (error: Error) => error.message);
  } finally {
    await requestResult(store().delete(key));
  }
}

const shorterText = (row: LocalRecoveryMaterial) => ({ ...row, text: row.text.slice(0, -1) });
const otherBlocks = (row: LocalRecoveryMaterial) =>
  ({ ...row, blocks: row.blocks.map((block) => ({ ...block, text: `${block.text}?` })) });
// The text and the blocks agree, but the patch of the chain has the digest of the text before the change.
const shorterTextAndBlocks = (row: LocalRecoveryMaterial) => ({ ...shorterText(row),
  blocks: row.blocks.map((block, index) => index === row.blocks.length - 1 ? { ...block, text: block.text.slice(0, -1) } : block) });
// The last record names a record that the chain has no patch of.
const otherLastRecord = (row: LocalRecoveryMaterial) => ({ ...row, records: row.records.map((record, index) =>
  index === row.records.length - 1 ? { ...record, completed_intent_record_id: uuidV7(crypto) } : record) });
// Only the reason of the group changes, so the text agrees with its chain.
const otherReason = (row: LocalRecoveryMaterial) => ({ ...row, group: { ...row.group,
  settlement: { ...row.group.settlement, reconfirmation_reason: "binding_changed" } } }) as LocalRecoveryMaterial;
// Only the time of the first record changes.
const otherRecordTime = (row: LocalRecoveryMaterial) => ({ ...row, records: row.records.map((record, index) =>
  index === 0 ? { ...record, created_at: new Date(0).toISOString() } : record) });
// Only the checkpoint digest of the chain changes; the patches stay.
const otherCheckpoint = (row: LocalRecoveryMaterial) => ({ ...row, chains: row.chains.map((chain) => ({ ...chain,
  checkpoint_ref: { ...chain.checkpoint_ref, materialized_payload_digest: row.records[0]!.payload_digest } })) });
// The chain of the group is in the row two times.
const twoChains = (row: LocalRecoveryMaterial) => ({ ...row, chains: [...row.chains, ...row.chains] });
const changes = [shorterText, shorterTextAndBlocks, otherLastRecord, otherReason, otherRecordTime, otherCheckpoint,
  twoChains];
// Only the blocks change: their text, or the kind of a block.
const headingBlocks = (row: LocalRecoveryMaterial) =>
  ({ ...row, blocks: row.blocks.map((block) => ({ ...block, block_kind: "heading" as const })) });
const blockChanges = [otherBlocks, headingBlocks];

/** The same Journal in another Editor Session, with its own empty partition. */
const otherSession = (workspace: EditorWorkspace): EditorWorkspace => ({ ...workspace,
  partition: { ...workspace.partition, journal_partition_id: uuidV7(crypto), editor_session_id: uuidV7(crypto) } });

it("retires a group whose local recovery the author kept with the collected group after it", async () => {
  const workspace = await openWorkspace((server) => { server.reconfirmEdits = true; });
  // The response of the Author Edit does not arrive, and the read of its outcome gives `requires_reconfirmation`.
  await workspace.typeAtEnd("!");
  await expect.poll(workspace.saveState, { timeout: 10_000 }).toBe("needs_attention");
  await expect.poll(() => workspace.page().querySelector("[data-local-recovery-continue]")).not.toBeNull();
  const kept = recoveryTexts(workspace);
  // Before the author keeps the text, the group is open work (ADR 0107).
  const openBeforeChoice = await journalHasOpenWork(workspace.workspace());
  Object.assign(workspace.server, { reconfirmEdits: false, acceptEdits: true, editState: true });
  workspace.page().querySelector<HTMLButtonElement>("[data-local-recovery-continue]")!.click();
  await expect.poll(() => [workspace.page().querySelector("[data-local-recovery-continue]"), workspace.saveState(),
    workspace.ready().editable]).toEqual([null, "saved", true]);
  const before = await readers(workspace.workspace());
  const damagedBefore = await withChangedRows(workspace.workspace(), () => readers(workspace.workspace()));
  // A second Editor Session reads the row while the group is in the working set of the first.
  const beforeInSecond = await readLocalRecovery(otherSession(workspace.workspace()));
  // The copy has the value of the row that the Journal read checked, under the key of another group.
  const copied = await withCopiedRow(workspace.workspace(), () => readLocalRecovery(workspace.workspace()));
  const blocksBefore = await withChangedRows(workspace.workspace(), () => readers(workspace.workspace()), blockChanges);
  const blocksBeforeInSecond = await withChangedRows(workspace.workspace(),
    () => readLocalRecovery(otherSession(workspace.workspace())), blockChanges);
  const damagedBeforeInSecond = await withChangedRows(workspace.workspace(),
    () => readLocalRecovery(otherSession(workspace.workspace())));

  const afterFirst = await typeBatches(workspace, 2, 3);
  const journal = await journalState(workspace.workspace());
  await workspace.reload();
  await expect.poll(() => recoveryTexts(workspace)).toEqual(kept);
  const after = await readers(workspace.workspace());
  const damagedAfter = await withChangedRows(workspace.workspace(), () => readLocalRecovery(workspace.workspace()));
  const second = otherSession(workspace.workspace());
  const afterInSecond = await readLocalRecovery(second);
  const damagedAfterInSecond = await withChangedRows(workspace.workspace(), () => readLocalRecovery(second));
  const blocksAfter = await withChangedRows(workspace.workspace(), async () =>
    [await readLocalRecovery(workspace.workspace()), await readLocalRecovery(second)], blockChanges);

  // The kept group leaves with the first collected group, at the first input of the second batch.
  expect({ afterFirst, journal }).toEqual({ afterFirst: [2, 1],
    journal: { records: 3, groups: 1, uncollected: [], left: ["1-1:outcome_query_requires_reconfirmation", "2-4:applied_receipt_settled"] } });
  expect([kept, openBeforeChoice, copied]).toEqual([["Base!"], true, "Local recovery record is corrupt"]);
  // Each reader gives the kept text before and after the group left. The Journal reads the row of a group in its
  // working set; `readLocalRecovery` reads each row. A changed row is refused before and after.
  expect(before).toMatchObject({ working: true, read: [{ disposition: "retained_for_manual_reentry", text: "Base!" }] });
  expect(before.read).toEqual(listed(before.validated));
  expect(after).toEqual({ validated: [], read: before.read, working: false });
  expect([beforeInSecond, afterInSecond]).toEqual([before.read, before.read]);
  const corrupt = changes.map(() => "Local recovery record is corrupt");
  expect({ damagedBefore, damagedBeforeInSecond, damagedAfter, damagedAfterInSecond }).toEqual({
    damagedBefore: corrupt, damagedBeforeInSecond: corrupt, damagedAfter: corrupt, damagedAfterInSecond: corrupt });
  // The Journal read checks the blocks of a row of its working set. The list gives no stored block, so a changed block
  // reaches no reader.
  expect({ blocksBefore, blocksBeforeInSecond, blocksAfter }).toEqual({
    blocksBefore: blockChanges.map(() => "Local recovery record is corrupt"),
    blocksBeforeInSecond: blockChanges.map(() => before.read),
    blocksAfter: blockChanges.map(() => [before.read, before.read]) });
}, 60_000);

it("reads no retained row of a group that left the working set at each read of the Journal", async () => {
  const workspace = await openWorkspace();
  const ready = workspace.workspace();
  const prefix = `${recoveryPrefix}${ready.partition.journal_partition_id}:`;
  const write = ready.database.transaction("metadata", "readwrite");
  const keys = Array.from({ length: MAX_WORKING_JOURNAL_ITEMS + 1 }, () => `${prefix}${uuidV7(crypto)}`);
  for (const key of keys) write.objectStore("metadata").put({ key, value: { format_version: 1 } });
  await new Promise((resolve) => { write.oncomplete = resolve; });
  try {
    const snapshot = await validateJournalSnapshot(ready, await readJournalSnapshot(ready));
    expect(snapshot.localRecovery).toEqual([]);
  } finally {
    const remove = ready.database.transaction("metadata", "readwrite");
    for (const key of keys) remove.objectStore("metadata").delete(key);
    await new Promise((resolve) => { remove.oncomplete = resolve; });
  }
});
