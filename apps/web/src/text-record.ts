import type { ApplyAuthorEditRequest, AuthorEditProposalTarget, EditorBaseSnapshot }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { requestResult, transactionResult } from "./indexed-db-request.ts";
import { recoveryRowKey, type RecoveryRow } from "./local-recovery-record.ts";
import type { ManuscriptParagraph } from "./manuscript-doc.ts";

// The text that the Server does not have yet. One row has one change of one text, with the whole text before and after it.
// A page changes the last row of a text until the request of that row goes. The rows are in the store `metadata` of the
// Local Edit Journal, so one transaction can move a text from its row into 本地恢复内容.

interface Row {
  /** The place in the order of the rows. */
  sequence: number;
  /** The idempotency key of its request, and the last part of the key of its row in 本地恢复内容. */
  key: string;
  /** The exact request, from before its first send. The row takes no more text then. */
  sent?: ApplyAuthorEditRequest;
  chapter_id: string;
}
export interface UnsavedChapterText extends Row {
  candidate?: undefined;
  before: readonly ManuscriptParagraph[];
  after: readonly ManuscriptParagraph[];
}
export interface UnsavedCandidateText extends Row {
  candidate: AuthorEditProposalTarget;
  /** The heads of the open Proposals that the page knows. */
  heads: readonly string[];
  before: string;
  after: string;
}
export type UnsavedText = UnsavedChapterText | UnsavedCandidateText;

/** A change of the rows that is in the store whole or not at all. */
export interface TextChange {
  remove?: readonly UnsavedText[];
  /** It comes after `remove`. */
  put?: readonly UnsavedText[];
  /** Rows of 本地恢复内容. */
  list?: readonly RecoveryRow[];
  /** The base of the Editor Session of the partition. */
  base?: { journal_partition_id: string; value: EditorBaseSnapshot };
}

const PREFIX = "unsaved_text:";
const OWNER = "unsaved_text_owner";
const SEQUENCE = "local_intent_sequence";

const readable = ({ key, value: row }: { key: string; value: UnsavedText | null }): boolean => row != null
  && key === PREFIX + row.sequence && typeof row.key === "string" && typeof row.chapter_id === "string"
  && [row.before, row.after].every((text) => row.candidate === undefined ? Array.isArray(text) : typeof text === "string");

/**
 * Makes `owner` the one page that changes the rows, and gives them in their order with the next free sequence. A row that
 * the page cannot read stays in the store, and the author can write on. `unread` is true when there is one: the store then
 * has text that no page shows.
 */
export async function takeTexts(database: IDBDatabase, owner: string)
  : Promise<{ texts: UnsavedText[]; next: number; unread: boolean }> {
  const transaction = database.transaction("metadata", "readwrite", { durability: "strict" });
  const metadata = transaction.objectStore("metadata");
  const [rows, last] = await Promise.all([
    requestResult(metadata.getAll(IDBKeyRange.bound(PREFIX, `${PREFIX}\uffff`))),
    requestResult(metadata.get(SEQUENCE)),
  ]) as [{ key: string; value: UnsavedText }[], { value: number } | undefined];
  metadata.put({ key: OWNER, value: owner });
  await transactionResult(transaction);
  const texts = rows.filter(readable).map(({ value }) => value).sort((left, right) => left.sequence - right.sequence);
  // A new text never takes the place of a row in the store, also when the page cannot read that row.
  const used = rows.map(({ key }) => Number(key.slice(PREFIX.length))).filter(Number.isSafeInteger);
  return { texts, next: Math.max(last?.value ?? 0, ...used) + 1, unread: texts.length < rows.length };
}

/**
 * Writes `change`. It is false, and nothing changes, when another page took the rows. A write that fails changes nothing
 * too. The sequence of a new row does not come again after its row leaves, because rows of 本地恢复内容 have it in their keys.
 */
export async function changeTexts(database: IDBDatabase, owner: string,
  { remove = [], put = [], list = [], base }: TextChange): Promise<boolean> {
  // A text that is in the store before a send or after a move stays there after a crash of the browser.
  const transaction = database.transaction("metadata", "readwrite",
    { durability: put.length + list.length > 0 ? "strict" : "default" });
  const metadata = transaction.objectStore("metadata");
  const [current, last] = await Promise.all([requestResult(metadata.get(OWNER)), requestResult(metadata.get(SEQUENCE))]) as
    [{ value: string } | undefined, { value: number } | undefined];
  if (current?.value !== owner) return false;
  try {
    for (const { sequence } of remove) metadata.delete(PREFIX + sequence);
    for (const text of put) metadata.put({ key: PREFIX + text.sequence, value: text });
    for (const row of list) metadata.put({ key: recoveryRowKey(row), value: row });
    if (base !== undefined) metadata.put({ key: `active_base:${base.journal_partition_id}`, value: base.value });
    const sequence = Math.max(...put.map((text) => text.sequence), 0);
    if (sequence > (last?.value ?? 0)) metadata.put({ key: SEQUENCE, value: sequence });
  } catch (error) {
    // A `put` that throws at once does not end the transaction, which would then delete the rows of `remove`.
    transaction.abort();
    throw error;
  }
  await transactionResult(transaction);
  return true;
}
