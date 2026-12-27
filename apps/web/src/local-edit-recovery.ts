import type { ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { requestResult as result } from "./indexed-db-request.ts";
import { earlierJournalKey, hasCurrentSubmissionShape, openProposalKey, recoveryKey, recoveryPrefix, removedChapterKey, RECOVERY_PAGE_SIZE, type EarlierJournalText, type LocalRecoveryMaterial, type OpenProposalText, type RemovedChapterText } from "./local-recovery-record.ts";

export type RecoveryItem = LocalRecoveryMaterial | EarlierJournalText | RemovedChapterText | OpenProposalText;
const itemKey = (item: RecoveryItem) => item.disposition === "retained_from_earlier_journal" ? earlierJournalKey(item)
  : item.disposition === "retained_from_removed_chapter" ? removedChapterKey(item)
    : item.disposition === "retained_from_open_proposal" ? openProposalKey(item) : recoveryKey(item);
const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/** The store of a Project. */
export interface StoredRecovery { readonly database: IDBDatabase; readonly project_scope: ProjectScope }

/** Reads one page of the rows of 本地恢复内容, of each Editor Session of the Project. */
export async function readLocalRecovery({ database, project_scope: projectScope }: StoredRecovery, after?: RecoveryItem): Promise<RecoveryItem[]> {
  const retained: RecoveryItem[] = [];
  for (let cursor = after; retained.length < RECOVERY_PAGE_SIZE;) {
    const limit = RECOVERY_PAGE_SIZE - retained.length;
    const rows = await result(database.transaction("metadata").objectStore("metadata").getAll(
      IDBKeyRange.bound(cursor ? itemKey(cursor) : recoveryPrefix, recoveryPrefix + "\uffff", cursor !== undefined), limit,
    )) as { value: RecoveryItem }[];
    const page = rows.map((row) => row.value);
    if (page.some((item) => item.format_version !== 1 || (item.disposition === "retained_from_earlier_journal"
      || item.disposition === "retained_from_removed_chapter" || item.disposition === "retained_from_open_proposal"
      ? typeof (item.disposition === "retained_from_removed_chapter" && item.proposal_target === undefined
        ? item.text ?? "" : item.text) !== "string" || !equal(item.project_scope, projectScope)
      : item.disposition !== "retained_for_manual_reentry"
        || item.group.settlement.kind !== "outcome_query_requires_reconfirmation"
        || !equal(item.group.project_scope, projectScope)))) {
      throw new Error("Local recovery record is corrupt");
    }
    // A retained record with a shape of a removed path stays in the store, and the page shows no text of it (ADR 0099).
    // The other records of the page stay available.
    // A row of a removed Chapter without text only closes the work of the Chapter.
    retained.push(...page.filter((item) => item.disposition === "retained_from_earlier_journal"
      || item.disposition === "retained_from_open_proposal"
      || (item.disposition === "retained_from_removed_chapter" ? item.text !== undefined
        : hasCurrentSubmissionShape(item.group, item.records))));
    if (page.length < limit) break;
    cursor = page.at(-1);
  }
  return retained;
}
