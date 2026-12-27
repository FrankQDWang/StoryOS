import { applyAuthorEditPrimitive } from "./author-edit-primitive.ts";
import type { JournalIntentRecord, JournalPartition, JournalPayloadChain, JournalSubmissionGroup } from "./editor-types.ts";
import { requestResult, transactionResult } from "./indexed-db-request.ts";
import { checkpointBlocksForChain } from "./local-edit-journal.ts";
import { closedByRemoval, partitionMarkKey, readRecoveryDispositions, readRemovedChapters, recoveryRowKey,
  retainedRecoverySequences, unsavedText, type EarlierJournalText } from "./local-recovery-record.ts";
import { flattenChapterBody, paragraphsEqual } from "./manuscript-doc.ts";
import type { EditorBaseSnapshot } from "../../../generated/typescript/storyos-public-release-1/client.mjs";

/** The Server has the text of `group`. */
const applied = ({ settlement }: JournalSubmissionGroup): boolean => settlement?.kind === "applied_receipt_settled"
  || settlement?.kind === "zero_authority_receipt_settled"
    && (settlement.effect.kind === "proposal_revised" || settlement.effect.kind === "no_effect");

/**
 * Moves the unsaved text of the store of an earlier page into 本地恢复内容 (ADR 0167). `session` is the stored name of the
 * Editor Session, and its text moves. With `null`, the browser has no name, and the text of each partition that no page
 * moved or left moves. The empty name moves nothing. It is true when a text moved: the page then opens a new Editor
 * Session. The rows of a partition that the page cannot read stay as they are.
 */
export async function moveEarlierTexts(database: IDBDatabase, session: string | null): Promise<boolean> {
  if (session === "") return false;
  const read = database.transaction(["partitions", "metadata"], "readonly");
  const prefix = partitionMarkKey("");
  const [partitions, marks] = await Promise.all([
    requestResult(read.objectStore("partitions").getAll()) as Promise<JournalPartition[]>,
    requestResult(read.objectStore("metadata").getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`))),
  ]);
  let moved = false;
  for (const partition of partitions) {
    const mark = partitionMarkKey(partition.journal_partition_id);
    if (marks.includes(mark) || session !== null && partition.editor_session_id !== session) continue;
    const texts = await textsOf(database, partition);
    if (texts.length === 0) continue;
    const transaction = database.transaction("metadata", "readwrite", { durability: "strict" });
    for (const text of texts) transaction.objectStore("metadata").put({ key: recoveryRowKey(text), value: text });
    transaction.objectStore("metadata").put({ key: mark, value: { by: "retained" } });
    await transactionResult(transaction);
    moved = true;
  }
  return moved;
}

/** The last text of the Chapter and of each candidate of `partition` with input that no applied save has. */
async function textsOf(database: IDBDatabase, partition: JournalPartition): Promise<EarlierJournalText[]> {
  const id = partition.journal_partition_id;
  const transaction = database.transaction(["metadata", "intents", "payload_chains", "submission_groups"], "readonly");
  const rows = (store: string) => requestResult(transaction.objectStore(store).index("working_partition").getAll(id));
  const kept = readRecoveryDispositions(transaction, { partition });
  const [records, chains, groups, base] = await Promise.all([rows("intents"), rows("payload_chains"),
    rows("submission_groups"), requestResult(transaction.objectStore("metadata").get(`active_base:${id}`))]) as
    [JournalIntentRecord[], JournalPayloadChain[], JournalSubmissionGroup[], { value: EditorBaseSnapshot } | undefined];
  const removedChapters = await readRemovedChapters(transaction, { partition }, records.map((record) => record.chapter_object_id));
  const localRecovery = await kept;
  try {
    // The Server has these texts, or 本地恢复内容 has them.
    const settled = new Set([...retainedRecoverySequences({ localRecovery }), ...groups.filter(applied).flatMap((group) =>
      group.ordered_coverage.map((item) => item.local_intent_sequence))]);
    const last = new Map<string, JournalIntentRecord>();
    for (const record of records.sort((left, right) => left.local_intent_sequence - right.local_intent_sequence)) {
      const { local_intent_sequence: sequence, chapter_object_id: chapter, proposal_target: target } = record;
      if (settled.has(sequence) || closedByRemoval({ removedChapters }, chapter, sequence)) continue;
      last.set(target ? `${target.proposal_id}:${target.operation_id}` : chapter, record);
    }
    return [...last.values()].flatMap((record) => {
      const target = record.proposal_target;
      const chain = chains.find((item) => item.payload_chain_id === record.payload_chain_ref);
      const checkpoint = chain?.checkpoint_ref.materialized_payload;
      if (chain === undefined || checkpoint === undefined) throw new Error("A record of the earlier store has no text");
      const blocks = target === undefined ? checkpointBlocksForChain(chain)
        : [{ manuscript_block_id: target.manuscript_block_id, block_kind: "paragraph" as const, text: checkpoint }];
      for (const patch of chain.ordered_patch_refs) {
        if (patch.local_intent_sequence > record.local_intent_sequence) break;
        for (const primitive of patch.normalized_primitives!) applyAuthorEditPrimitive(blocks, primitive);
      }
      if (target === undefined && base?.value.chapter_id === record.chapter_object_id
        && paragraphsEqual(blocks, base.value.materialized_revision.blocks)) return [];
      return [unsavedText(partition, flattenChapterBody(blocks),
        target && { proposal_id: target.proposal_id, operation_id: target.operation_id })];
    });
  } catch {
    return [];
  }
}
