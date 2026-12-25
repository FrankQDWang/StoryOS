import type { GetManuscriptTreeResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { EditorWorkspace, JournalIntentRecord, ValidatedJournalSnapshot } from "./editor-types.ts";
import { MAX_WORKING_JOURNAL_ITEMS } from "./journal-working-set.ts";
import { flattenChapterBody, paragraphsEqual, type ManuscriptParagraph } from "./manuscript-doc.ts";
import { chaptersWithOpenWork, readJournalSnapshot, validateJournalSnapshot } from "./local-edit-journal.ts";
import { closedByRemoval, recoveryRequest as result, removedChapterKey, retainedRecoverySequences,
  type RemovedChapterText }
  from "./local-recovery-record.ts";

const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/**
 * Closes the open Author Edit work of each Chapter that the Server removed (issue 2211). Open work of a Chapter that is
 * not the Chapter of the base asks the Server for the manuscript tree, which lists each Chapter that is not removed.
 * The work existed before the read, so a Chapter that the tree does not list was removed. For each such Chapter, the
 * partition gets one recovery row for each target with the text after its last record, and the rows close the work.
 * A Chapter with a group whose outcome is not known keeps its work. The value tells if the check wrote rows. With `own`,
 * the check has the Chapter of the base too, because it is possible that the Server removed that one. `own.shown` is
 * the text that the page shows of it, with the input that is not in the Journal. A save that the Server refused with
 * `target_mismatch` went to a removed Chapter, so its work closes with no read of the tree, also when the Chapter came
 * back.
 */
export async function closeRemovedChapterWork(workspace: EditorWorkspace, { readTree, read, own }: {
  readTree: () => Promise<GetManuscriptTreeResponse>;
  read?: ValidatedJournalSnapshot;
  own?: { shown?: readonly ManuscriptParagraph[] | undefined };
}): Promise<boolean> {
  const snapshot = read ?? await validateJournalSnapshot(workspace, await readJournalSnapshot(workspace));
  const base = workspace.session.base_snapshot;
  // A Chapter with no record after its closure has nothing more to close.
  const lastSequence = (chapterId: string) => Math.max(0, ...snapshot.records
    .filter((record) => record.chapter_object_id === chapterId).map((record) => record.local_intent_sequence));
  const refused = new Set(snapshot.groups.filter(({ settlement }) =>
    settlement.kind === "zero_authority_receipt_settled" && settlement.effect.kind === "refused"
      && settlement.effect.reason === "target_mismatch").filter((group) => !closedByRemoval(snapshot,
    group.frozen_request_body.chapter_id, group.covered_sequence_range.last)).map((group) => group.frozen_request_body.chapter_id));
  const open = [...chaptersWithOpenWork(snapshot, base)]
    .filter(([chapterId, unknown]) => !unknown
      && (own !== undefined || chapterId !== base.chapter_id || refused.has(chapterId))
      && !closedByRemoval(snapshot, chapterId, lastSequence(chapterId)));
  if (open.length === 0) return false;
  if (open.some(([chapterId]) => !refused.has(chapterId))) {
    workspace.listedChapters = new Set((await readTree()).volumes.flatMap((volume) =>
      volume.chapters.map((chapter) => chapter.chapter_id)));
  }
  const removed = open.map(([chapterId]) => chapterId).filter((chapterId) =>
    refused.has(chapterId) || workspace.listedChapters?.has(chapterId) === false);
  if (removed.length === 0) return false;
  // The recovery list already shows the text of a group that the author kept.
  const kept = retainedRecoverySequences(snapshot);
  const row = (chapterId: string, record?: JournalIntentRecord): RemovedChapterText => {
    const target = record?.proposal_target;
    const text = record && !kept.has(record.local_intent_sequence)
      ? snapshot.bodyBySequence.get(record.local_intent_sequence) : undefined;
    return { disposition: "retained_from_removed_chapter", format_version: 1,
      project_scope: workspace.partition.project_scope, journal_partition_id: workspace.partition.journal_partition_id,
      chapter_id: chapterId, closed_through_sequence: lastSequence(chapterId),
      ...(target ? { proposal_target: { proposal_id: target.proposal_id, operation_id: target.operation_id } } : {}),
      ...(text === undefined ? {} : { text }) };
  };
  // One row for the text of each removed Chapter, and one for each of its candidates with a known text.
  const rows = new Map(removed.map((chapterId) => [`${chapterId}::`, row(chapterId)]));
  // A record that an earlier closure closed has its text in a row of that closure.
  for (const record of snapshot.records) {
    if (!removed.includes(record.chapter_object_id)
      || closedByRemoval(snapshot, record.chapter_object_id, record.local_intent_sequence)) continue;
    const target = record.proposal_target;
    const next = row(record.chapter_object_id, record);
    const key = `${record.chapter_object_id}:${target?.proposal_id ?? ""}:${target?.operation_id ?? ""}`;
    if (target === undefined || next.text !== undefined) rows.set(key, next);
    else rows.delete(key);
  }
  if (own?.shown !== undefined && removed.includes(base.chapter_id)
    && !paragraphsEqual(own.shown, base.materialized_revision.blocks)) {
    rows.set(`${base.chapter_id}::`, { ...row(base.chapter_id), text: flattenChapterBody(own.shown) });
  }
  const partitionId = workspace.partition.journal_partition_id;
  const transaction = workspace.database.transaction(["metadata", "intents", "submission_groups"], "readwrite",
    { durability: "strict" });
  const completed = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Local Edit Journal changed"));
    transaction.onerror = () => reject(transaction.error);
  });
  const [records, groups] = await Promise.all(["intents", "submission_groups"].map((store) =>
    result(transaction.objectStore(store).index("working_partition").getAll(partitionId,
      MAX_WORKING_JOURNAL_ITEMS + 1)))) as [JournalIntentRecord[], typeof snapshot.groups];
  records.sort((left, right) => left.local_intent_sequence - right.local_intent_sequence);
  groups.sort((left, right) => left.covered_sequence_range.first - right.covered_sequence_range.first);
  // The rows close only the work that this check read.
  if (!equal(records, snapshot.records) || !equal(groups, snapshot.groups)) {
    transaction.abort();
    return completed.then(() => false, () => false);
  }
  for (const value of rows.values()) transaction.objectStore("metadata").put({ key: removedChapterKey(value), value });
  await completed;
  return true;
}
