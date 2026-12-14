import type { JournalPartition } from "./editor-types.ts";
import { holdsEditorSessionLock, lockSessionForScan } from "./editor-session-lock.ts";
import { requestResult, transactionResult } from "./indexed-db-request.ts";
import { examinePartition, sessionTransferTarget, version5SessionIds } from "./journal-version-5-upgrade.ts";
import {
  earlierJournalKey, partitionMarkKey, partitionSeenKey, recoveryPrefix, type EarlierJournalText,
} from "./local-recovery-record.ts";

/**
 * The mark of a partition that no load examines again (ADR 0122). `scanned`: a scan of a new tab examined it.
 * `retained`: the version 5 upgrade kept its text. `copying`: the open of a new Session copies the text of a stored
 * Session to it. `left`: the page left it for the Session `to`, which has its text.
 */
export type PartitionMark = { by: "scanned" | "retained" | "copying" }
  | { by: "left"; to: { editor_session_id: string; journal_partition_id: string } };

const MARK_PREFIX = partitionMarkKey("");

/** Puts the text of each partition of a closed tab in local recovery one time, and sends none of it (ADR 0122). */
export async function retainClosedTabWork(database: IDBDatabase, cryptoImpl: Crypto,
  maxJsonStringUtf8Bytes: number): Promise<void> {
  const read = database.transaction(["partitions", "metadata"], "readonly");
  const [partitions, marked, version5] = await Promise.all([
    requestResult(read.objectStore("partitions").getAll()) as Promise<JournalPartition[]>,
    markedPartitions(read.objectStore("metadata")),
    version5SessionIds(read.objectStore("metadata")),
  ]);
  const ends = new Map<string, () => void>();
  try {
    const locked: JournalPartition[] = [];
    for (const partition of partitions) {
      const sessionId = partition.editor_session_id;
      if (marked.has(partition.journal_partition_id) || version5.has(sessionId)) continue;
      if (!ends.has(sessionId)) {
        if (holdsEditorSessionLock(sessionId)) continue;
        const end = await lockSessionForScan(sessionId);
        if (end === undefined) continue;
        ends.set(sessionId, end);
      }
      locked.push(partition);
    }
    if (locked.length === 0) return;
    // Another scan can mark a partition before this scan has its lock.
    const markedNow = await markedPartitions(database.transaction("metadata", "readonly").objectStore("metadata"));
    const candidates = locked.filter((partition) => !markedNow.has(partition.journal_partition_id));
    for (const [sessionId, end] of ends) {
      if (candidates.some((partition) => partition.editor_session_id === sessionId)) continue;
      ends.delete(sessionId);
      end();
    }
    const found: { partitionId: string; texts: EarlierJournalText[] }[] = [];
    for (const { journal_partition_id: partitionId } of candidates) {
      const examined = await examinePartition(database, partitionId, cryptoImpl, maxJsonStringUtf8Bytes);
      if (examined === undefined) continue;
      // A partition of this client with only decision work stays for a take-over.
      if (examined.authorWork || !await partitionSeen(database, partitionId)
        || !await partitionHasDecisionWork(database, partitionId)) found.push({ partitionId, texts: examined.texts });
    }
    if (found.length === 0) return;
    const transaction = database.transaction("metadata", "readwrite");
    const metadata = transaction.objectStore("metadata");
    // A scan of another page that marked the partition in the meantime wrote the same rows.
    for (const { partitionId, texts } of found) {
      if (await requestResult(metadata.getKey(partitionMarkKey(partitionId))) !== undefined) continue;
      for (const text of texts) metadata.put({ key: earlierJournalKey(text), value: text });
      metadata.put({ key: partitionMarkKey(partitionId), value: { by: "scanned" } satisfies PartitionMark });
    }
    await transactionResult(transaction);
  } finally {
    for (const end of ends.values()) end();
  }
}

/** The partitions that have a mark. */
async function markedPartitions(metadata: IDBObjectStore): Promise<Set<string>> {
  const keys = await requestResult(metadata.getAllKeys(IDBKeyRange.bound(MARK_PREFIX, `${MARK_PREFIX}\uffff`)));
  return new Set(keys.map((key) => String(key).slice(MARK_PREFIX.length)));
}

async function partitionSeen(database: IDBDatabase, partitionId: string): Promise<boolean> {
  return await requestResult(database.transaction("metadata", "readonly").objectStore("metadata")
    .getKey(partitionSeenKey(partitionId))) !== undefined;
}

/** Tells if the partition has a decision flight, an unresolved Withdrawal, or a retained recovery row. */
export async function partitionHasDecisionWork(database: IDBDatabase, partitionId: string): Promise<boolean> {
  const metadata = database.transaction("metadata", "readonly").objectStore("metadata");
  const rows = (prefix: string) => requestResult(metadata.getAll(IDBKeyRange.bound(
    `${prefix}${partitionId}:`, `${prefix}${partitionId}:\uffff`)));
  const [acceptances, rejections, withdrawals, retained] = await Promise.all([rows("acceptance:"),
    rows("rejection:"), rows("withdraw:"), rows(recoveryPrefix)]) as [unknown[], unknown[],
    { settlement?: unknown }[], unknown[]];
  return acceptances.length + rejections.length + retained.length > 0
    || withdrawals.some((row) => row.settlement === "unresolved");
}

/**
 * The open of a stored Session removes what a scan wrote for its partition: the tab was not closed, and its editor
 * shows that text. The rows of the version 5 upgrade stay. It runs in the open transaction of the partition.
 */
export async function undoScan(metadata: IDBObjectStore, partitionId: string): Promise<void> {
  const mark = await requestResult(metadata.get(partitionMarkKey(partitionId))) as
    { value: PartitionMark } | undefined;
  if (mark?.value.by !== "scanned") return;
  const rows = `${recoveryPrefix}${partitionId}:earlier_journal`;
  metadata.delete(partitionMarkKey(partitionId));
  metadata.delete(IDBKeyRange.bound(rows, `${rows}\uffff`));
}

/**
 * Ends a copy to a new Session in one transaction: the stored partition gets the mark `left` with the new Session, and
 * the mark `copying` of the new partition goes. A stop before it keeps the stored Session with no mark.
 */
export async function endSessionCopy(database: IDBDatabase, storedPartitionId: string,
  to: { editor_session_id: string; journal_partition_id: string }): Promise<void> {
  const transaction = database.transaction("metadata", "readwrite");
  const metadata = transaction.objectStore("metadata");
  metadata.put({ key: partitionMarkKey(storedPartitionId), value: { by: "left", to } satisfies PartitionMark });
  metadata.delete(partitionMarkKey(to.journal_partition_id));
  await transactionResult(transaction);
}

/**
 * The Session that a load of the stored Session `editorSessionId` goes on in, in one read: the target of a transfer of
 * the version 5 rows (`recordSessionTransfer`), or the Session that a partition of `partitionPrefix` left for
 * (`endSessionCopy`). It is "unavailable" when that Session has a mark, so the load has no stored Session.
 */
export async function sessionAfter(database: IDBDatabase, editorSessionId: string, partitionPrefix: string)
  : Promise<string | "unavailable" | undefined> {
  const metadata = database.transaction("metadata", "readonly").objectStore("metadata");
  const marks = requestResult(metadata.getAll(IDBKeyRange.bound(partitionMarkKey(partitionPrefix),
    `${partitionMarkKey(partitionPrefix)}\uffff`))) as Promise<{ value: PartitionMark }[]>;
  const transfer = await sessionTransferTarget(metadata, editorSessionId);
  if (transfer !== undefined) return transfer;
  const left = (await marks).find((mark) => mark.value.by === "left")?.value;
  if (left?.by !== "left") return undefined;
  const target = await requestResult(metadata.getKey(partitionMarkKey(left.to.journal_partition_id)));
  return target === undefined ? left.to.editor_session_id : "unavailable";
}
