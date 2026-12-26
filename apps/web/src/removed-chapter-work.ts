import type { GetManuscriptTreeResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { EditorWorkspace, JournalIntentRecord, JournalSubmissionGroup, ValidatedJournalSnapshot, ShownText }
  from "./editor-types.ts";
import { MAX_WORKING_JOURNAL_ITEMS } from "./journal-working-set.ts";
import { flattenChapterBody, paragraphsEqual } from "./manuscript-doc.ts";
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
 * Before the text of a group whose outcome is not known goes to a row, `closeKeys` closes its key (ADR 0160). A Chapter with a
 * group that stays unknown keeps its work: the second pass has no `closeKeys`, and it leaves out each such Chapter. The value
 * tells if the check closed keys or wrote rows, so the caller reads the Journal again. With `own`,
 * the check has the Chapter of the base too, because it is possible that the Server removed that one. `own.shown` is
 * the text that the page shows of it, with the input that is not in the Journal. `own.left` is the Chapter that the tab
 * leaves also when it is listed again, so the keys of its groups close too. Only the tree tells that a Chapter is removed:
 * the Server gives the refusal `target_mismatch` for other reasons too.
 */
export async function closeRemovedChapterWork(workspace: EditorWorkspace, { readTree, read, own, closeKeys }: {
  closeKeys?: ((groups: JournalSubmissionGroup[]) => Promise<void>) | undefined;
  readTree: () => Promise<GetManuscriptTreeResponse>;
  read?: ValidatedJournalSnapshot;
  own?: { shown?: ShownText | undefined; left?: unknown };
}): Promise<boolean> {
  const snapshot = read ?? await validateJournalSnapshot(workspace, await readJournalSnapshot(workspace));
  const base = workspace.session.base_snapshot;
  // A Chapter with no record after its closure has nothing more to close.
  const lastSequence = (chapterId: string) => Math.max(0, ...snapshot.records
    .filter((record) => record.chapter_object_id === chapterId).map((record) => record.local_intent_sequence));
  const open = [...chaptersWithOpenWork(snapshot, base)]
    .filter(([chapterId, unknown]) => (!unknown || closeKeys !== undefined)
      && (own !== undefined || chapterId !== base.chapter_id)
      && !closedByRemoval(snapshot, chapterId, lastSequence(chapterId)));
  if (open.length === 0) return false;
  const listed = workspace.listedChapters = new Set((await readTree()).volumes.flatMap((volume) =>
    volume.chapters.map((chapter) => chapter.chapter_id)));
  const gone = open.filter(([chapterId]) => !listed.has(chapterId));
  const lost = open.filter(([chapterId, unknown]) => unknown && (!listed.has(chapterId) || chapterId === own?.left))
    .map(([chapterId]) => chapterId);
  if (closeKeys !== undefined && lost.length > 0) {
    await closeKeys(snapshot.groups.filter((group) => lost.includes(group.frozen_request_body.chapter_id)));
    await closeRemovedChapterWork(workspace, { readTree, ...(own === undefined ? {} : { own }) });
    return true;
  }
  const removed = gone.map(([chapterId]) => chapterId);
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
  const shown = removed.includes(base.chapter_id) ? own?.shown : undefined;
  if (shown !== undefined) {
    const { blocks, candidates } = shown;
    if (!paragraphsEqual(blocks, base.materialized_revision.blocks)) {
      rows.set(`${base.chapter_id}::`, { ...row(base.chapter_id), text: flattenChapterBody(blocks) });
    }
    for (const [key, text] of candidates) {
      const [proposal_id, operation_id] = key.split(":") as [string, string];
      rows.set(`${base.chapter_id}:${key}`, { ...row(base.chapter_id), proposal_target: { proposal_id, operation_id }, text });
    }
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
  shown?.onPlaced?.();
  return true;
}
