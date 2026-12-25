import { keepCandidateText } from "./earlier-base-catch-up.ts";
import type { EditorWorkspace, ShownText } from "./editor-types.ts";
import { transactionResult } from "./indexed-db-request.ts";
import { rebuildPendingProjection } from "./local-edit-journal.ts";
import type { ManuscriptParagraph } from "./manuscript-doc.ts";
import { earlierJournalKey, memoryPrefix, unsavedText } from "./local-recovery-record.ts";

/**
 * Puts the input that is only in the memory of an editor part into the recovery list (ADR 0159): each run of
 * paragraphs of `blocks` whose text a load does not give, and each candidate. `blocks` is `undefined` with no input in
 * the Chapter. A later write of the same part replaces its rows.
 */
export async function keepMemory(workspace: EditorWorkspace, editorPartId: string,
  { blocks: shown, candidates }: { blocks: readonly ManuscriptParagraph[] | undefined; candidates: ShownText["candidates"] }): Promise<void> {
  const { partition, session, database } = workspace;
  // A Journal that does not read gives no text at a load, so the page then has only the text of the Server.
  const base = await rebuildPendingProjection(workspace).then(({ blocks }) => blocks,
    () => session.base_snapshot.materialized_revision.blocks);
  const { runs } = keepCandidateText({ base, shown: shown ?? base }, new Set(base.map((block) => block.manuscript_block_id)));
  const rows = [...runs.map(({ manuscript_block_id, text }) => ({ ...unsavedText(partition, text),
    memory: { editor_part_id: editorPartId, manuscript_block_id } })),
  ...[...candidates].map(([key, text]) => {
    const [proposal_id, operation_id] = key.split(":") as [string, string];
    return { ...unsavedText(partition, text, { proposal_id, operation_id }), memory: { editor_part_id: editorPartId } };
  })];
  const transaction = database.transaction("metadata", "readwrite", { durability: "strict" });
  const metadata = transaction.objectStore("metadata");
  const prefix = memoryPrefix(partition.journal_partition_id, editorPartId);
  metadata.delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`));
  for (const value of rows) metadata.put({ key: earlierJournalKey(value), value });
  await transactionResult(transaction);
}
