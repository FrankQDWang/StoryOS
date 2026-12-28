import { requestResult } from "./indexed-db-request.ts";
import type { EditorWorkspace, JournalIntentRecord, JournalPayloadChain, JournalSubmissionGroup } from "./editor-types.ts";
import type { ManuscriptParagraph } from "./manuscript-doc.ts";

/** The most rows of one kind that a page reads for one partition. */
const MAX_WORKING_JOURNAL_ITEMS = 2400;
const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/**
 * A row of an earlier page: a save that the author kept, and the input that came before the editor stopped at it
 * (`records`, #2566). The text is the one after the last of these records with the target of the group.
 */
export interface LocalRecoveryMaterial {
  disposition: "retained_for_manual_reentry";
  format_version: 1;
  group: JournalSubmissionGroup;
  records: JournalIntentRecord[];
  chains: JournalPayloadChain[];
  text: string;
  blocks: ManuscriptParagraph[];
  /** The last text of each other target of the records: another candidate, or the Chapter. */
  others?: EarlierJournalText[];
}

/**
 * A text of an earlier Journal partition: the last text of a version 5 partition that the upgrade did not change, the
 * text of a partition of an earlier tab (ADR 0166), or the text of a tab that it cannot save (ADR 0158). It is the Chapter
 * text, or the text of one candidate when it has `proposal_target`. A text of `LocalRecoveryMaterial.others` has
 * `journal_submission_group_id`.
 */
export interface EarlierJournalText {
  disposition: "retained_from_earlier_journal";
  format_version: 1;
  project_scope: JournalSubmissionGroup["project_scope"];
  journal_partition_id: string;
  journal_submission_group_id?: string;
  proposal_target?: { proposal_id: string; operation_id: string };
  /**
   * The text was only in the memory of one editor part, and not in the Journal (ADR 0159). For a text of the Chapter,
   * `manuscript_block_id` is its first Block.
   */
  memory?: { editor_part_id: string; manuscript_block_id?: string };
  text: string;
}

/** The row of a text of a partition that the Server does not have: of the Chapter, or of the candidate `target`. */
export const unsavedText = (partition: Pick<EditorWorkspace["partition"], "project_scope" | "journal_partition_id">,
  text: string, target?: EarlierJournalText["proposal_target"]): EarlierJournalText => ({ format_version: 1,
  disposition: "retained_from_earlier_journal", project_scope: partition.project_scope,
  journal_partition_id: partition.journal_partition_id, ...(target ? { proposal_target: target } : {}), text });

/**
 * The text of the open Author Edit work of a Chapter that the Server removed (issue 2211): the text after the last record
 * of the Chapter, or of one candidate when it has `proposal_target`. The row closes that work in its partition. Each
 * removed Chapter has a row without `proposal_target`. That row has no `text` when the Journal does not keep the text of
 * the last record of the Chapter (the Server collected its payload) or the author kept the group of that record, and
 * the recovery list does not show it. The rows close only the records of the Chapter up to `closed_through_sequence`, so
 * the input of a Chapter that an Author Undo restores stays open.
 */
export interface RemovedChapterText {
  disposition: "retained_from_removed_chapter";
  format_version: 1;
  project_scope: JournalSubmissionGroup["project_scope"];
  journal_partition_id: string;
  chapter_id: string;
  proposal_target?: { proposal_id: string; operation_id: string };
  text?: string;
  closed_through_sequence: number;
}

/**
 * The text that a tab showed and that did not go again after an open candidate stopped a group (ADR 0158). The
 * catch-up writes it when the stored partition leaves for the new Editor Session, and it closes no work. Its key does not
 * start with the partition, so the reads of the work of a partition do not count it.
 */
export interface OpenProposalText {
  disposition: "retained_from_open_proposal";
  format_version: 1;
  project_scope: JournalSubmissionGroup["project_scope"];
  journal_partition_id: string;
  journal_submission_group_id: string;
  /** The first Block of the run in the text of the tab. */
  manuscript_block_id: string;
  text: string;
}

export const RECOVERY_PAGE_SIZE = 20;
export const recoveryPrefix = "local_retained_recovery:";
/** The metadata key of the mark of a partition: its text is in the recovery list, or in a later partition. */
export const partitionMarkKey = (partitionId: string) => `partition_closed:${partitionId}`;
export const recoveryKey = (material: LocalRecoveryMaterial) => recoveryPrefix + material.group.journal_partition_id + ":" + material.group.journal_submission_group_id;
/** The keys of the rows of the memory of one editor part. No load removes or replaces them. */
const memoryPrefix = (partitionId: string, editorPartId: string) => `${recoveryPrefix}memory:${partitionId}:${editorPartId}:`;
export const earlierJournalKey = (text: EarlierJournalText) => (text.memory
  ? memoryPrefix(text.journal_partition_id, text.memory.editor_part_id) + (text.memory.manuscript_block_id ?? "")
  : recoveryPrefix + text.journal_partition_id + ":earlier_journal")
  + (text.journal_submission_group_id ? `:${text.journal_submission_group_id}` : "")
  + (text.proposal_target ? `:${text.proposal_target.proposal_id}:${text.proposal_target.operation_id}` : "");

export const openProposalKey = (text: OpenProposalText) => `${recoveryPrefix}open_proposal:${text.journal_partition_id}:`
  + `${text.journal_submission_group_id}:${text.manuscript_block_id}`;

const removedChapterPrefix = (partitionId: string) => `${recoveryPrefix}${partitionId}:removed_chapter:`;
// Each closure of a Chapter has its own rows, so a later closure keeps the text of an earlier one.
export const removedChapterKey = (text: RemovedChapterText) => removedChapterPrefix(text.journal_partition_id)
  + text.chapter_id + `:${text.closed_through_sequence}` + (text.proposal_target ? `:${text.proposal_target.proposal_id}:${text.proposal_target.operation_id}` : "");

/** A row of the recovery list that has a text and no group of the Journal. */
export type RecoveryRow = EarlierJournalText | OpenProposalText | RemovedChapterText;
export const recoveryRowKey = (row: RecoveryRow): string => row.disposition === "retained_from_removed_chapter"
  ? removedChapterKey(row) : row.disposition === "retained_from_open_proposal" ? openProposalKey(row) : earlierJournalKey(row);

/**
 * For each Chapter of `chapterIds` whose open Author Edit work the partition closed because the Server removed it, the
 * last closed sequence. The rows of other removed Chapters stay in the store for the recovery list, and this read does
 * not count them.
 */
export async function readRemovedChapters(transaction: IDBTransaction, workspace: Pick<EditorWorkspace, "partition">,
  chapterIds: string[]): Promise<Record<string, number>> {
  const prefix = removedChapterPrefix(workspace.partition.journal_partition_id);
  const chapters = [...new Set(chapterIds)].sort();
  const rowsOfChapters = await Promise.all(chapters.map((chapterId) => requestResult(transaction.objectStore("metadata")
    .getAll(IDBKeyRange.bound(prefix + chapterId, prefix + chapterId + "\uffff"), MAX_WORKING_JOURNAL_ITEMS + 1),
  ) as Promise<{ value: Partial<RemovedChapterText> }[]>));
  if (rowsOfChapters.some((rows, index) => rows.length > MAX_WORKING_JOURNAL_ITEMS || rows.some(({ value }) =>
    value.format_version !== 1 || value.disposition !== "retained_from_removed_chapter"
    || value.chapter_id !== chapters[index]
    || !Number.isSafeInteger(value.closed_through_sequence) || value.closed_through_sequence! < 1
    || typeof (value.text ?? (value.proposal_target ? undefined : "")) !== "string"
    || value.journal_partition_id !== workspace.partition.journal_partition_id
    || !equal(value.project_scope, workspace.partition.project_scope)))) {
    throw new Error("Local recovery record is corrupt");
  }
  return Object.fromEntries(chapters.flatMap((chapterId, index) => rowsOfChapters[index]!.length === 0 ? []
    : [[chapterId, Math.max(...rowsOfChapters[index]!.map(({ value }) => value.closed_through_sequence!))]]));
}

/** Tells if the closure of the removed Chapter `chapterId` closed its record `sequence`. */
export function closedByRemoval(snapshot: { readonly removedChapters?: Record<string, number> }, chapterId: string,
  sequence: number): boolean {
  return Object.hasOwn(snapshot.removedChapters ?? {}, chapterId) && snapshot.removedChapters![chapterId]! >= sequence;
}

export async function readRecoveryDispositions(transaction: IDBTransaction, workspace: Pick<EditorWorkspace, "partition">): Promise<LocalRecoveryMaterial[]> {
  const prefix = recoveryPrefix + workspace.partition.journal_partition_id + ":";
  // The keys of the rows of removed Chapters come after the keys of groups and of a version 5 Journal.
  const rows = await requestResult(transaction.objectStore("metadata").getAll(
    IDBKeyRange.bound(prefix, removedChapterPrefix(workspace.partition.journal_partition_id), false, true),
    MAX_WORKING_JOURNAL_ITEMS + 1,
  )) as { value: LocalRecoveryMaterial }[];
  if (rows.length > MAX_WORKING_JOURNAL_ITEMS) throw new Error("Local recovery limit failed");
  // A text of a version 5 Journal has no group. Only the local recovery panel reads it.
  return rows.map((row) => row.value).filter((value) =>
    (value as { disposition?: unknown }).disposition !== "retained_from_earlier_journal");
}

export function retainedRecoverySequences(snapshot: { readonly localRecovery?: readonly LocalRecoveryMaterial[] }): Set<number> {
  return new Set((snapshot.localRecovery ?? []).flatMap((item) => {
    // The records have those of the group.
    if (!Array.isArray(item.records)
      || (item.records.at(-1)?.local_intent_sequence ?? 0) < (item.group?.covered_sequence_range?.last ?? Infinity)) {
      throw new Error("Local recovery record is corrupt");
    }
    return item.records.map((record) => record.local_intent_sequence);
  }));
}

const AUTHOR_EDIT_PRIMITIVE_KINDS = new Set(["replace_selection", "replace_block_selection", "split_block",
  "join_blocks", "move_block", "retype_block", "set_first_line"]);
const ZERO_AUTHORITY_EFFECT_KINDS = new Set(["proposal_revised", "no_effect", "conflicted", "refused"]);

/**
 * True when the primitives have only the kinds of the current contract. The Web writes `replace_selection` only for a
 * Proposal candidate. An authoritative `replace_selection` of an earlier client has no Block identity, so it is false.
 */
function currentPrimitives(primitives: { kind: unknown }[] | undefined, candidate: boolean) {
  return (primitives ?? []).every((primitive) => AUTHOR_EDIT_PRIMITIVE_KINDS.has(String(primitive.kind))
    && (candidate || primitive.kind !== "replace_selection"));
}

/** True when an intent record has only the shapes of the current contract (ADR 0099). */
function hasCurrentRecordShape(record: JournalIntentRecord) {
  return record.retry_source?.kind === "fresh_editor_intent"
    && currentPrimitives(record.author_edit_unit?.normalized_primitives, record.proposal_target !== undefined);
}

/**
 * True when a group and its records have only the shapes of the current contract. A stored shape of a removed path,
 * for example a Draft retry, a structured primitive, or a Draft settlement, is false (ADR 0099). The check only
 * refuses: no reader converts or sends an earlier shape.
 */
export function hasCurrentSubmissionShape(group: JournalSubmissionGroup, records: JournalIntentRecord[] = []) {
  const request = group.frozen_request_body as JournalSubmissionGroup["frozen_request_body"] & { retry_source?: unknown };
  const settlement = group.settlement as { kind?: unknown; effect?: { kind?: unknown } };
  return request.retry_source === undefined
    && (request.author_edit_units ?? []).every((unit) =>
      currentPrimitives(unit.normalized_primitives, request.proposal_target !== undefined))
    && (settlement.kind !== "zero_authority_receipt_settled"
      || ZERO_AUTHORITY_EFFECT_KINDS.has(String(settlement.effect?.kind)))
    && records.every(hasCurrentRecordShape);
}
