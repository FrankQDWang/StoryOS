import type { JournalPartition } from "./editor-types.ts";
import { lockSessionForScan } from "./editor-session-lock.ts";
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
        || !await decisionWork(database, partitionId, false)) found.push({ partitionId, texts: examined.texts });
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
  return decisionWork(database, partitionId, true);
}

/** The decision work that a take-over can send: a decision flight or an unresolved Withdrawal. */
async function decisionWork(database: IDBDatabase, partitionId: string, withRecovery: boolean): Promise<boolean> {
  const metadata = database.transaction("metadata", "readonly").objectStore("metadata");
  const rows = (prefix: string) => requestResult(metadata.getAll(IDBKeyRange.bound(
    `${prefix}${partitionId}:`, `${prefix}${partitionId}:\uffff`)));
  const [acceptances, rejections, withdrawals, retained] = await Promise.all([rows("acceptance:"),
    rows("rejection:"), rows("withdraw:"), withRecovery ? rows(recoveryPrefix) : []]) as [unknown[], unknown[],
    { settlement?: unknown }[], unknown[]];
  return acceptances.length + rejections.length + retained.length > 0
    || withdrawals.some((row) => row.settlement === "unresolved");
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
 * Runs when the page has the lock of the stored Session `editorSessionId`, before each decision of the open. It removes
 * the mark `scanned` and the rows of a scan from each partition of `partitionPrefix`: the tab was not closed. It gives
 * the Session that the load goes on in: the target of a transfer of the version 5 rows (`recordSessionTransfer`), or
 * the Session that a partition left for (`endSessionCopy`). That Session is "unavailable" when it has the mark
 * `retained` or `copying`, and the load then has no stored Session. A Session with the mark `left` gives its own next
 * Session at the next call.
 */
export async function takeStoredSession(database: IDBDatabase, editorSessionId: string, partitionPrefix: string)
  : Promise<string | "unavailable" | undefined> {
  const transaction = database.transaction("metadata", "readwrite");
  const metadata = transaction.objectStore("metadata");
  const [marks, transfer] = await Promise.all([requestResult(metadata.getAll(IDBKeyRange.bound(
    partitionMarkKey(partitionPrefix), `${partitionMarkKey(partitionPrefix)}\uffff`))) as
    Promise<{ key: string; value: PartitionMark }[]>, sessionTransferTarget(metadata, editorSessionId)]);
  for (const mark of marks) {
    if (mark.value.by !== "scanned") continue;
    const rows = `${recoveryPrefix}${mark.key.slice(MARK_PREFIX.length)}:earlier_journal`;
    metadata.delete(mark.key);
    metadata.delete(IDBKeyRange.bound(rows, `${rows}\uffff`));
  }
  const left = marks.find((mark) => mark.value.by === "left")?.value;
  let next: string | "unavailable" | undefined = transfer;
  if (next === undefined && left?.by === "left") {
    const target = await requestResult(metadata.get(partitionMarkKey(left.to.journal_partition_id))) as
      { value: PartitionMark } | undefined;
    next = target === undefined || target.value.by === "scanned" || target.value.by === "left"
      ? left.to.editor_session_id : "unavailable";
  }
  await transactionResult(transaction);
  return next;
}
