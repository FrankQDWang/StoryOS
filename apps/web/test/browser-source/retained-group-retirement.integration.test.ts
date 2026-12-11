// Acceptance tests of issue 1775: a group whose local recovery the author kept leaves the working set (ADR 0036), and
// the cases 2 and 3 of the issue, which issue 2211 owns.
import { expect, it } from "vitest";

import type { EditorWorkspace } from "../../src/editor-types.ts";
import { readJournalSnapshot, validateJournalSnapshot } from "../../src/local-edit-journal.ts";
import { readLocalRecovery, type LocalRecoveryMaterial } from "../../src/local-edit-recovery.ts";
import { MAX_WORKING_JOURNAL_ITEMS } from "../../src/journal-working-set.ts";
import { recoveryPrefix } from "../../src/local-recovery-record.ts";
import { uuidV7 } from "../../src/client-identity.ts";
import { openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER, requestResult } from "./scenario.ts";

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

/** Writes each change of the retained row in turn, runs `read`, and writes the row back. Gives each failure of `read`. */
async function withChangedRows(workspace: EditorWorkspace, read: () => Promise<unknown>) {
  const failures: string[] = [];
  for (const change of changes) failures.push(await withChangedRow(workspace, change, read));
  return failures;
}

/** Writes `change` of the retained row, runs `read`, and writes the row back. Gives the failure of `read`. */
async function withChangedRow(workspace: EditorWorkspace, change: (row: LocalRecoveryMaterial) => LocalRecoveryMaterial,
  read: () => Promise<unknown>) {
  const store = () => workspace.database.transaction("metadata", "readwrite").objectStore("metadata");
  const prefix = `${recoveryPrefix}${workspace.partition.journal_partition_id}:`;
  const [row] = await requestResult(store().getAll(IDBKeyRange.bound(prefix, `${prefix}￿`))) as
    { key: string; value: LocalRecoveryMaterial }[];
  await requestResult(store().put({ key: row!.key, value: change(row!.value) }));
  try {
    return await read().then(() => "no failure", (error: Error) => error.message);
  } finally {
    await requestResult(store().put(row!));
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
const changes = [shorterText, otherBlocks, shorterTextAndBlocks, otherLastRecord, otherReason];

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
  Object.assign(workspace.server, { reconfirmEdits: false, acceptEdits: true, editState: true });
  workspace.page().querySelector<HTMLButtonElement>("[data-local-recovery-continue]")!.click();
  await expect.poll(() => [workspace.page().querySelector("[data-local-recovery-continue]"), workspace.saveState(),
    workspace.ready().editable]).toEqual([null, "saved", true]);
  const before = await readers(workspace.workspace());
  const damagedBefore = await withChangedRows(workspace.workspace(), () => readers(workspace.workspace()));

  const afterFirst = await typeBatches(workspace, 2, 3);
  const journal = await journalState(workspace.workspace());
  await workspace.reload();
  await expect.poll(() => recoveryTexts(workspace)).toEqual(kept);
  const after = await readers(workspace.workspace());
  const damagedAfter = await withChangedRows(workspace.workspace(), () => readLocalRecovery(workspace.workspace()));
  const second = otherSession(workspace.workspace());
  const inSecond = await readLocalRecovery(second);
  const damagedInSecond = await withChangedRows(workspace.workspace(), () => readLocalRecovery(second));

  // The kept group leaves with the first collected group, at the first input of the second batch.
  expect({ afterFirst, journal }).toEqual({ afterFirst: [2, 1],
    journal: { records: 3, groups: 1, uncollected: [], left: ["1-1:outcome_query_requires_reconfirmation", "2-4:applied_receipt_settled"] } });
  expect(kept).toEqual(["Base!"]);
  // Each reader gives the kept text before and after the group left. The Journal reads the row of a group in its
  // working set; `readLocalRecovery` reads each row. A changed row is refused before and after.
  expect(before).toMatchObject({ working: true, read: [{ disposition: "retained_for_manual_reentry", text: "Base!" }] });
  expect(before.validated).toEqual(before.read);
  expect(after).toEqual({ validated: [], read: before.read, working: false });
  expect(inSecond).toEqual(before.read);
  expect({ damagedBefore, damagedAfter, damagedInSecond }).toEqual({
    damagedBefore: changes.map(() => "Local recovery record is corrupt"),
    damagedAfter: changes.map(() => "Local recovery record is corrupt"),
    damagedInSecond: changes.map(() => "Local recovery record is corrupt") });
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

// Case 2 of #1775 (#2211): a group of Chapter A that is not closed stops the save. In another tab, the author deletes
// Chapter A, and the Server moves the base of this Editor Session to the next Chapter. The reload keeps the partition.
it.each([
  // Another tab saves an edit of Chapter A first, so the Server refuses this edit on its stale head.
  ["conflicted", (server: Workspace["server"]) => {
    Object.assign(server, { acceptEdits: true, editState: true });
    server.beforeEdit.push(() => server.editElsewhere(CHAPTER));
  }],
  ["outcome_query_requires_reconfirmation", (server: Workspace["server"]) => { server.reconfirmEdits = true; }],
] as const)("keeps a %s group of a Chapter that another tab deleted in the working set", async (settlement, prepare) => {
  const workspace = await openWorkspace(prepare);
  await workspace.typeAtEnd("!");
  await expect.poll(workspace.saveState, { timeout: 10_000 }).toBe("needs_attention");
  Object.assign(workspace.server, { reconfirmEdits: false, acceptEdits: true, editState: true });
  workspace.server.deleteElsewhere(CHAPTER);
  await workspace.reload();
  await expect.poll(() => workspace.ready()).toMatchObject({ body: "Beta", editable: true });
  const opened = workspace.saveState();
  const afterFirst = await typeBatches(workspace, 2, 3);
  // Behavior of today: the group is not closed, so nothing leaves, and input in Chapter B continues behind it.
  expect({ opened, afterFirst, journal: await journalState(workspace.workspace()) }).toEqual({ opened: "saved",
    afterFirst: [2, 5], journal: { records: 7, groups: 3, uncollected: [`1-1:${settlement}`], left: [] } });
}, 60_000);

// Case 3 of #1775 (#2211): the input of a Challenge wait follows the first group. Another tab saves an edit of Chapter
// A after the first group, so the Server refuses the group of the input of the wait on its stale head. Then the same
// deletion of Chapter A moves the base to the next Chapter.
it("stops input after a reload when a conflicted follower group is of a Chapter that another tab deleted", async () => {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, editState: true });
    server.beforeEdit.push(() => {}, () => server.editElsewhere(CHAPTER));
  });
  // The first Challenge of the Author Edit has a rate limit.
  workspace.server.limited = true;
  await workspace.typeAtEnd("!?");
  await expect.poll(() => workspace.waits.length, { timeout: 10_000 }).toBe(1);
  await workspace.typeAtEnd("x");
  await expect.poll(async () => (await journalState(workspace.workspace())).records).toBe(2);
  workspace.waits[0]!();
  await expect.poll(workspace.saveState, { timeout: 10_000 }).toBe("needs_attention");
  const settled = await journalState(workspace.workspace());
  workspace.server.deleteElsewhere(CHAPTER);
  await workspace.reload();
  const opened = { ...workspace.ready(), state: workspace.saveState(), failure: workspace.failure() };
  await workspace.typeAtEnd("y");
  await expect.poll(workspace.saveState, { timeout: 10_000 }).toBe("needs_attention");
  // Behavior of today: the record that follows stays active, so the editor shows its text of Chapter A on the base of
  // the next Chapter. The first input stops at once, so the working set does not grow.
  expect({ settled, opened, after: { ...workspace.ready(), failure: workspace.failure() },
    journal: await journalState(workspace.workspace()) }).toMatchObject({
    settled: { uncollected: ["1-1:applied_receipt_settled", "2-2:conflicted"] },
    opened: { body: "Base!?x", editable: true, state: "saving" },
    after: { editable: false, failure: "One pending Author Edit is required" },
    journal: { records: 2, groups: 2 } });
}, 60_000);
