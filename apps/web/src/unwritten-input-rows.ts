import { changedRuns } from "./earlier-base-catch-up.ts";
import type { EditorWorkspace, ShownText } from "./editor-types.ts";
import { transactionResult } from "./indexed-db-request.ts";
import { rebuildPendingProjection } from "./local-edit-journal.ts";
import { earlierJournalKey, memoryPrefix, unsavedText } from "./local-recovery-record.ts";
import type { ManuscriptParagraph } from "./manuscript-doc.ts";

/**
 * Writes the rows of the recovery list for the input of an editor part that is not in the Journal (ADR 0159): one for
 * each run of paragraphs of `blocks` whose text a load does not give, and one for each candidate. A row has text. `blocks` is
 * `undefined` with no such input in the Chapter. The rows replace the earlier ones of the same part. It ends after the
 * commit.
 */
export async function writeRowsOfUnwrittenInput(workspace: EditorWorkspace, editorPartId: string, { blocks, candidates }:
  { blocks: readonly ManuscriptParagraph[] | undefined; candidates: ShownText["candidates"] }): Promise<void> {
  const { partition, session, database } = workspace;
  // A Journal that does not read gives no text at a load, so the page then has only the text of the Server.
  const base = await rebuildPendingProjection(workspace).then((projection) => projection.blocks,
    () => session.base_snapshot.materialized_revision.blocks);
  const rows = [...changedRuns(base, blocks ?? base).map(({ manuscript_block_id, text }) => ({ ...unsavedText(partition, text),
    memory: { editor_part_id: editorPartId, manuscript_block_id } })),
  ...[...candidates].filter(([, text]) => text !== "").map(([key, text]) => {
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
