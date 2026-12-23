import { uuidV7 } from "../../src/client-identity.ts";
import type { EditorWorkspace, JournalPayloadChain, JournalSnapshot, ReplaceSelectionEdit } from "../../src/editor-types.ts";
import { appendAuthorEdit, digestJournalValue, readJournalSnapshot } from "../../src/local-edit-journal.ts";
import type { CandidateSelectionEdit } from "../../src/local-edit-journal.ts";

type RunEdit = (ReplaceSelectionEdit | CandidateSelectionEdit) & { createdAt: string };

/**
 * Puts the inputs of one undo group into the Journal, and gives the working set after the first input. The product
 * appends the first and the last input. The records between them are copies of the first record with their own edit, and
 * one transaction writes them, because an append reads each record of the working set again. The append of the last input
 * validates each written record and its digests.
 */
export async function appendRun(workspace: EditorWorkspace, edits: readonly RunEdit[]): Promise<JournalSnapshot> {
  await appendAuthorEdit(workspace, edits[0]!);
  const afterFirst = await readJournalSnapshot(workspace);
  if (edits.length > 2) await writeRecords(workspace, afterFirst, edits.slice(1, -1));
  if (edits.length > 1) await appendAuthorEdit(workspace, edits.at(-1)!);
  return afterFirst;
}

async function writeRecords(workspace: EditorWorkspace, { records, payloadChains }: JournalSnapshot,
  edits: readonly RunEdit[]) {
  const first = records.at(-1)!;
  const chain = payloadChains.find((item) => item.payload_chain_id === first.payload_chain_ref)!;
  const unit = first.author_edit_unit!;
  const written = await Promise.all(edits.map(async ({ from, to, text, resultingBody, createdAt }, index) => {
    const sequence = first.local_intent_sequence + index + 1;
    const authorEditUnit = { ...unit, normalized_primitives: [{ ...unit.normalized_primitives[0]!, from, to, text }],
      selection_snapshot: { ...unit.selection_snapshot, from, to } } as typeof unit;
    const id = uuidV7(crypto);
    const record = { ...first, completed_intent_record_id: id, local_intent_sequence: sequence,
      author_edit_unit: authorEditUnit, payload_digest: await digestJournalValue(authorEditUnit, crypto),
      projection_dependency: { ...first.projection_dependency, prior_sequence: sequence - 1 }, created_at: createdAt };
    const patch: JournalPayloadChain["ordered_patch_refs"][number] = { patch_id: uuidV7(crypto),
      completed_intent_record_id: id, local_intent_sequence: sequence,
      normalized_primitives: authorEditUnit.normalized_primitives,
      resulting_payload_digest: await digestJournalValue(resultingBody, crypto) };
    return { record, patch };
  }));
  const last = written.at(-1)!.record.local_intent_sequence;
  const transaction = workspace.database.transaction(["metadata", "intents", "payload_chains"], "readwrite");
  const completed = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
  for (const { record } of written) transaction.objectStore("intents").add(record);
  transaction.objectStore("payload_chains").put({ ...chain,
    ordered_patch_refs: [...chain.ordered_patch_refs, ...written.map(({ patch }) => patch)] });
  const metadata = transaction.objectStore("metadata");
  metadata.put({ key: "local_intent_sequence", value: last });
  metadata.put({ key: `durable_high_watermark:${workspace.partition.journal_partition_id}`, value: last });
  await completed;
}
