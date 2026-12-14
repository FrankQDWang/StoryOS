import type { JournalPartition } from "./editor-types.ts";
import { holdsEditorSessionLock, lockEditorSession, releaseEditorSession } from "./editor-session-lock.ts";
import { requestResult, transactionResult } from "./indexed-db-request.ts";
import { listedVersion5Session, retainPartitionTexts } from "./journal-version-5-upgrade.ts";
import { partitionMarkKey } from "./local-recovery-record.ts";

/**
 * Puts the text of each Journal partition of a closed tab in local recovery one time (#2261, ADR 0122). A load with no
 * stored Editor Session calls it. A partition of a closed tab has no mark, is not a Session of the version 5 rows, and no
 * page holds the lock of its Session. This client sends none of its work. Without Web Locks, the client cannot tell an
 * open tab from a closed one, so it does nothing. Each lock that it takes ends before it returns.
 */
export async function retainClosedTabWork(database: IDBDatabase, cryptoImpl: Crypto,
  maxJsonStringUtf8Bytes: number): Promise<void> {
  if (globalThis.navigator?.locks === undefined) return;
  const marked = async (partitionId: string) => await requestResult(database.transaction("metadata", "readonly")
    .objectStore("metadata").get(partitionMarkKey(partitionId))) !== undefined;
  const partitions = await requestResult(database.transaction("partitions", "readonly").objectStore("partitions")
    .getAll()) as JournalPartition[];
  const locked: string[] = [];
  try {
    const closed: string[] = [];
    for (const { journal_partition_id: partitionId, editor_session_id: sessionId } of partitions) {
      if (holdsEditorSessionLock(sessionId) && !locked.includes(sessionId)) continue;
      if (await listedVersion5Session(database, sessionId) !== undefined) continue;
      if (!locked.includes(sessionId)) {
        if (!await lockEditorSession(sessionId)) continue;
        locked.push(sessionId);
      }
      // The mark is read after the lock, because another tab can retain the partition before this tab gets the lock.
      if (!await marked(partitionId)) closed.push(partitionId);
    }
    if (closed.length > 0) await retainPartitionTexts(database, closed, cryptoImpl, maxJsonStringUtf8Bytes);
  } finally {
    for (const sessionId of locked) releaseEditorSession(sessionId);
  }
}

/** Marks the partition of a stored Editor Session that the page leaves for another Session (#2261). */
export async function markLeftPartition(database: IDBDatabase, partitionId: string): Promise<void> {
  const transaction = database.transaction("metadata", "readwrite");
  transaction.objectStore("metadata").put({ key: partitionMarkKey(partitionId), value: { by: "left" } });
  await transactionResult(transaction);
}
