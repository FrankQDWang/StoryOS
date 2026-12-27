import { applyAuthorEditPrimitive } from "./author-edit-primitive.ts";
import type { JournalIntentRecord, JournalPartition, JournalPayloadChain, JournalSubmissionGroup } from "./editor-types.ts";
import { requestResult, transactionResult } from "./indexed-db-request.ts";
import { closedByRemoval, partitionMarkKey, readRecoveryDispositions, readRemovedChapters, recoveryRowKey,
  retainedRecoverySequences, unsavedText, type EarlierJournalText } from "./local-recovery-record.ts";
import { flattenChapterBody, paragraphsEqual } from "./manuscript-doc.ts";
import type { EditorBaseSnapshot, ManuscriptBlock } from "../../../generated/typescript/storyos-public-release-1/client.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The Server has the text of `group`. */
const applied = ({ settlement }: JournalSubmissionGroup): boolean => settlement?.kind === "applied_receipt_settled"
  || settlement?.kind === "zero_authority_receipt_settled"
    && (settlement.effect.kind === "proposal_revised" || settlement.effect.kind === "no_effect");
/** The Server can have the text of `group`: the page got no Receipt. */
const unknown = ({ settlement }: JournalSubmissionGroup): boolean => settlement?.kind !== "applied_receipt_settled"
  && settlement?.kind !== "zero_authority_receipt_settled";

/**
 * Moves the unsaved text of the store of an earlier page into 本地恢复内容 (#2689). `session` is the stored name of the
 * Editor Session, and its text moves. With `null`, the browser has no name, and the text of each partition that no page
 * moved or left moves. The empty name moves nothing. With `moved`, a text moved, and the page then opens a new Editor
 * Session. With `unread`, the page cannot read a text: its rows stay as they are, and the next load tries again.
 */
export async function moveEarlierTexts(database: IDBDatabase, session: string | null): Promise<{ moved: boolean; unread: boolean }> {
  if (session === "") return { moved: false, unread: false };
  const read = database.transaction(["partitions", "metadata"], "readonly");
  const prefix = partitionMarkKey("");
  const [partitions, marks] = await Promise.all([
    requestResult(read.objectStore("partitions").getAll()) as Promise<JournalPartition[]>,
    requestResult(read.objectStore("metadata").getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`))),
  ]);
  let [moved, unread] = [false, false];
  for (const partition of partitions) {
    const mark = partitionMarkKey(partition.journal_partition_id);
    if (marks.includes(mark) || session !== null && partition.editor_session_id !== session) continue;
    const texts = await textsOf(database, partition, () => { unread = true; });
    if (texts.length === 0) continue;
    const transaction = database.transaction("metadata", "readwrite", { durability: "strict" });
    for (const text of texts) transaction.objectStore("metadata").put({ key: recoveryRowKey(text), value: text });
    transaction.objectStore("metadata").put({ key: mark, value: { by: "retained" } });
    await transactionResult(transaction);
    moved = true;
  }
  return { moved, unread };
}

/** The last text of the Chapter and of each candidate of `partition` with input that no applied save has. */
async function textsOf(database: IDBDatabase, partition: JournalPartition, onUnread: () => void): Promise<EarlierJournalText[]> {
  const id = partition.journal_partition_id;
  const transaction = database.transaction(["metadata", "intents", "payload_chains", "submission_groups"], "readonly");
  const rows = (store: string) => requestResult(transaction.objectStore(store).index("working_partition").getAll(id));
  try {
    const [records, chains, groups, base, localRecovery] = await Promise.all([rows("intents"), rows("payload_chains"),
      rows("submission_groups"), requestResult(transaction.objectStore("metadata").get(`active_base:${id}`)),
      readRecoveryDispositions(transaction, { partition })]) as [JournalIntentRecord[], JournalPayloadChain[],
      JournalSubmissionGroup[], { value: EditorBaseSnapshot } | undefined, Awaited<ReturnType<typeof readRecoveryDispositions>>];
    const removedChapters = await readRemovedChapters(transaction, { partition }, records.map((record) => record.chapter_object_id));
    // The Server has these texts, or 本地恢复内容 has them.
    const settled = new Set([...retainedRecoverySequences({ localRecovery }), ...groups.filter(applied).flatMap((group) =>
      group.ordered_coverage.map((item) => item.local_intent_sequence))]);
    const last = new Map<string, JournalIntentRecord>();
    for (const record of records.sort((left, right) => left.local_intent_sequence - right.local_intent_sequence)) {
      const { local_intent_sequence: sequence, chapter_object_id: chapter, proposal_target: target } = record;
      if (settled.has(sequence) || closedByRemoval({ removedChapters }, chapter, sequence)) continue;
      last.set(target ? `${target.proposal_id}:${target.operation_id}` : chapter, record);
    }
    const textOf = (record: JournalIntentRecord): EarlierJournalText[] => {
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
      const chapter = record.chapter_object_id;
      const ofBase = base?.value.chapter_id === chapter;
      // The text of the base again is the text of the Server only when each save of the Chapter has an end.
      if (target === undefined && ofBase && paragraphsEqual(blocks, base.value.materialized_revision.blocks)
        && !groups.some((group) => unknown(group) && group.frozen_request_body.chapter_id === chapter)) return [];
      return [{ ...unsavedText(partition, flattenChapterBody(blocks),
        target && { proposal_id: target.proposal_id, operation_id: target.operation_id }),
      // The row of the Chapter of the base has the key of the page of before. Another Chapter gets a row of its own.
      ...target === undefined && !ofBase ? { journal_submission_group_id: chapter } : {} }];
    };
    return [...last.values()].flatMap((record) => {
      try {
        return textOf(record);
      } catch {
        // The other texts of the Session still move.
        onUnread();
        return [];
      }
    });
  } catch {
    onUnread();
    return [];
  }
}

function isCheckpointBlock(value: unknown): value is ManuscriptBlock {
  if (typeof value !== "object" || value === null) return false;
  const block = value as Record<string, unknown>;
  return typeof block.manuscript_block_id === "string"
    && UUID.test(block.manuscript_block_id)
    && (block.block_kind === "paragraph" || block.block_kind === "heading")
    && typeof block.text === "string"
    && (block.first_line === undefined
      || block.block_kind === "paragraph" && (block.first_line === "indented" || block.first_line === "flush"));
}

function blocksFromCheckpoint(
  checkpoint: string,
  fallbackBlockId: string,
): ManuscriptBlock[] {
  if (checkpoint.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(checkpoint);
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every(isCheckpointBlock)) {
        return parsed.map((block) => ({
          manuscript_block_id: block.manuscript_block_id,
          block_kind: block.block_kind === "heading" ? "heading" as const : "paragraph" as const,
          text: block.text,
          ...block.first_line === undefined ? {} : { first_line: block.first_line },
        }));
      }
    } catch {
      // Display flatten is not a Block array.
    }
  }
  return [{
    manuscript_block_id: fallbackBlockId,
    block_kind: "paragraph",
    text: checkpoint,
  }];
}

function checkpointBlocksForChain(chain: JournalPayloadChain): ManuscriptBlock[] {
  const firstPrimitive = chain.ordered_patch_refs[0]?.normalized_primitives?.[0];
  const checkpointBlockId = firstPrimitive?.kind === "replace_block_selection"
    || firstPrimitive?.kind === "split_block"
    || firstPrimitive?.kind === "move_block"
    || firstPrimitive?.kind === "retype_block"
    || firstPrimitive?.kind === "set_first_line"
    ? firstPrimitive.manuscript_block_id
    : firstPrimitive?.kind === "join_blocks"
      ? firstPrimitive.left_manuscript_block_id
      : "journal-checkpoint";
  return blocksFromCheckpoint(chain.checkpoint_ref.materialized_payload ?? "", checkpointBlockId);
}
