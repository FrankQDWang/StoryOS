import type { EditorWorkspace, JournalSnapshot, JournalSubmissionGroup } from "./editor-types.ts";
import { digestJournalValue, hasCurrentSubmissionShape, readJournalSnapshot, validateJournalSnapshot } from "./local-edit-journal.ts";
import { MAX_WORKING_JOURNAL_ITEMS } from "./journal-working-set.ts";
import { hasVersion5Request } from "./journal-version-5-upgrade.ts";
import { earlierJournalKey, readRecoveryDispositions, recoveryKey, recoveryPrefix, recoveryMaterial, recoveryRequest as result, RECOVERY_PAGE_SIZE, type EarlierJournalText, type LocalRecoveryMaterial } from "./local-recovery-record.ts";
export type { EarlierJournalText, LocalRecoveryMaterial } from "./local-recovery-record.ts";

type RecoveryItem = LocalRecoveryMaterial | EarlierJournalText;
const itemKey = (item: RecoveryItem) => item.disposition === "retained_from_earlier_journal" ? earlierJournalKey(item) : recoveryKey(item);
const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/** Keep a terminal local source for manual re-entry without changing its settlement. */
export async function retainLocalRecovery(workspace: EditorWorkspace, groupId: string): Promise<void> {
  const snapshot = await validateJournalSnapshot(workspace, await readJournalSnapshot(workspace));
  const group = snapshot.groups.find((item) => item.journal_submission_group_id === groupId);
  if (!group || group.settlement.kind !== "outcome_query_requires_reconfirmation"
    || snapshot.groups.some((item) => item.settlement.kind === "unsettled")
    || snapshot.records.some((record) => !snapshot.covered.has(record.local_intent_sequence))) {
    throw new Error("Only a closed Author Edit can be kept for manual re-entry");
  }
  if (snapshot.localRecovery?.some((item) => item.group.journal_submission_group_id === groupId)) return;
  const material: LocalRecoveryMaterial = { ...recoveryMaterial(snapshot, group), disposition: "retained_for_manual_reentry" };
  const transaction = workspace.database.transaction(["metadata", "partitions", "submission_groups", "intents"], "readwrite", { durability: "strict" });
  const completed = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Local recovery changed"));
    transaction.onerror = () => reject(transaction.error);
  });
  const [currentGroups, currentRecords, dispositions, partition, base] = await Promise.all([
    result(transaction.objectStore("submission_groups").index("working_partition").getAll(workspace.partition.journal_partition_id, MAX_WORKING_JOURNAL_ITEMS + 1)),
    result(transaction.objectStore("intents").index("working_partition").getAll(workspace.partition.journal_partition_id, MAX_WORKING_JOURNAL_ITEMS + 1)),
    readRecoveryDispositions(transaction, workspace, snapshot.groups),
    result(transaction.objectStore("partitions").get(workspace.partition.journal_partition_id)),
    result(transaction.objectStore("metadata").get(`active_base:${workspace.partition.journal_partition_id}`)),
  ]);
  const groups = (currentGroups as JournalSubmissionGroup[]).sort((a, b) => a.covered_sequence_range.first - b.covered_sequence_range.first);
  const intents = (currentRecords as JournalSnapshot["records"]).sort((a, b) => a.local_intent_sequence - b.local_intent_sequence);
  if (!equal(partition, workspace.partition) || !equal((base as { value?: unknown } | undefined)?.value, snapshot.activeBase)
    || !equal(groups, snapshot.groups) || !equal(intents, snapshot.records) || !equal(dispositions, snapshot.localRecovery ?? [])) {
    transaction.abort();
    return completed;
  }
  transaction.objectStore("metadata").put({ key: recoveryKey(material), value: material });
  await completed;
}

/** A Journal row with no index of the working set. A row that is not in the store stays undefined. */
function withoutWorkingIndex(row: object | undefined) {
  if (row === undefined) return undefined;
  const { working_set_partition_id: _working, ...retained } = row as { working_set_partition_id?: unknown };
  return retained;
}

/**
 * Tells if a retained row binds its source (#1775). The row must equal the group, the records, and the chains of the
 * Journal, which do not change after the group needs reconfirmation, and the patch of its last record must have the
 * digest of its text. The list makes the blocks from the text, so the stored blocks are not checked.
 */
async function retainedRowBindsItsSource(workspace: EditorWorkspace, item: LocalRecoveryMaterial): Promise<boolean> {
  const transaction = workspace.database.transaction(["submission_groups", "intents", "payload_chains"]);
  const [group, records] = await Promise.all([
    result(transaction.objectStore("submission_groups").get(item.group.journal_submission_group_id)),
    Promise.all(item.group.ordered_coverage.map((coverage) => result(transaction.objectStore("intents")
      .get([item.group.journal_partition_id, coverage.local_intent_sequence])))),
  ]) as [object | undefined, ({ payload_chain_ref: string } | undefined)[]];
  // As the Journal does, the chains are the chains of the records, in the order of their identities.
  const chainIds = [...new Set(records.map((record) => record?.payload_chain_ref))].sort();
  const chains = await Promise.all(chainIds.map((id) => id === undefined ? undefined
    : result(transaction.objectStore("payload_chains").get(id)))) as (object | undefined)[];
  const last = item.records.find((record) => record.local_intent_sequence === item.group.covered_sequence_range.last);
  const patch = item.chains.find((chain) => chain.payload_chain_id === last?.payload_chain_ref)?.ordered_patch_refs
    .find((ref) => ref.completed_intent_record_id === last?.completed_intent_record_id);
  return group !== undefined && equal(withoutWorkingIndex(item.group), withoutWorkingIndex(group))
    && equal(item.records.map(withoutWorkingIndex), records.map(withoutWorkingIndex))
    && equal(item.chains.map(withoutWorkingIndex), chains.map(withoutWorkingIndex))
    && patch !== undefined
    && equal(await digestJournalValue(item.text, workspace.cryptoImpl), patch.resulting_payload_digest);
}

/** Read retained local material across this Project's Editor Sessions. */
export async function readLocalRecovery(workspace: EditorWorkspace, after?: RecoveryItem): Promise<RecoveryItem[]> {
  const snapshot = await validateJournalSnapshot(workspace, await readJournalSnapshot(workspace));
  const retained: RecoveryItem[] = [];
  for (let cursor = after; retained.length < RECOVERY_PAGE_SIZE;) {
    const limit = RECOVERY_PAGE_SIZE - retained.length;
    const rows = await result(workspace.database.transaction("metadata").objectStore("metadata").getAll(
      IDBKeyRange.bound(cursor ? itemKey(cursor) : recoveryPrefix, recoveryPrefix + "\uffff", cursor !== undefined), limit,
    )) as { key: string; value: RecoveryItem }[];
    const page = rows.map((row) => row.value);
    if (rows.some(({ key, value: item }) => item.format_version !== 1 || (item.disposition === "retained_from_earlier_journal"
      ? typeof item.text !== "string" || !equal(item.project_scope, workspace.partition.project_scope)
      : item.disposition !== "retained_for_manual_reentry" || key !== recoveryKey(item)
        || item.group.settlement.kind !== "outcome_query_requires_reconfirmation"
        || !equal(item.group.project_scope, workspace.partition.project_scope)))) {
      throw new Error("Local recovery record is corrupt");
    }
    // A retained record with a shape of a removed path stays in the store, and the page shows no text of it (ADR 0099).
    // The other records of the page stay available.
    const shown = page.filter((item) => item.disposition === "retained_from_earlier_journal"
      || hasCurrentSubmissionShape(item.group, item.records));
    for (const item of shown) {
      if (item.disposition === "retained_for_manual_reentry"
        && !snapshot.localRecovery?.some((checked) => equal(checked, item))
        && !await retainedRowBindsItsSource(workspace, item)) {
        throw new Error("Local recovery record is corrupt");
      }
    }
    // The digest of a patch binds only the text, and the base of a chain can move after the group leaves the working
    // set. Thus the list gives one paragraph of the bound text, and no stored block (#1775).
    retained.push(...shown.map((item) => item.disposition === "retained_from_earlier_journal" ? item
      : { ...item, blocks: [{ manuscript_block_id: "journal-checkpoint", block_kind: "paragraph" as const, text: item.text }] }));
    if (page.length < limit) break;
    cursor = page.at(-1);
  }
  const pending = after ? [] : snapshot.groups.filter((group) => group.settlement.kind === "outcome_query_requires_reconfirmation"
    && !snapshot.localRecovery?.some((item) => item.group.journal_submission_group_id === group.journal_submission_group_id))
    .map((group) => recoveryMaterial(snapshot, group));
  // The Server has no Admission of a rejected version 5 group, and the client sends no v1 request again. Its text is
  // in the editor and here, for manual re-entry.
  const rejected = after ? [] : snapshot.groups.filter((group) => hasVersion5Request(group)
    && group.settlement.kind === "outcome_query_rejected_no_admission").map((group): EarlierJournalText => {
    const target = group.frozen_request_body.proposal_target;
    return { format_version: 1, disposition: "retained_from_earlier_journal", project_scope: group.project_scope,
      journal_partition_id: group.journal_partition_id, journal_submission_group_id: group.journal_submission_group_id,
      ...(target ? { proposal_target: { proposal_id: target.proposal_id, operation_id: target.operation_id } } : {}),
      text: snapshot.bodyBySequence.get(group.covered_sequence_range.last)! };
  });
  return [...pending, ...rejected, ...retained];
}
