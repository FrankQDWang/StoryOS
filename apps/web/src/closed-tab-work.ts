import { StoryOSProtocolError } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { Release1ProtocolProfile } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { SECURITY_POLICY_REVISION } from "./client-identity.ts";
import type { JournalPartition } from "./editor-types.ts";
import { lockSessionForScan, lockStoredEditorSession, releaseEditorSession } from "./editor-session-lock.ts";
import { requestResult, transactionResult } from "./indexed-db-request.ts";
import { examinePartition, sessionTransferTarget, version5SessionIds } from "./journal-version-5-upgrade.ts";
import {
  earlierJournalKey, openProposalKey, partitionMarkKey, partitionSeenKey, recoveryPrefix, type EarlierJournalText,
  type OpenProposalText,
} from "./local-recovery-record.ts";

/**
 * The mark of a partition that no load examines again (ADR 0122). `scanned`: a scan of a new tab examined it.
 * `retained`: the version 5 upgrade kept its text. `copying`: the open of a new Session copies the text of a stored
 * Session to it. `left`: the page left it for the Session `to`, which has its text.
 */
export type PartitionMark = { by: "scanned" | "retained" | "copying" }
  | { by: "left"; to: { editor_session_id: string; journal_partition_id: string } };

const MARK_PREFIX = partitionMarkKey("");

/** The revisions of this client in a partition identifier, after the binding of its Editor Session. */
export interface ClientRevisions {
  client_contract_revision: string;
  security_policy_revision: string;
  limit_profile_revision: string;
}

/** The revisions of this client in each partition identifier (`partitionFrom` of the editor session module). */
export function clientRevisions(profile: Release1ProtocolProfile): ClientRevisions {
  return { client_contract_revision: profile.release_identity.web_client_contract_revision,
    security_policy_revision: SECURITY_POLICY_REVISION, limit_profile_revision: profile.limit_profile_revision };
}

/** The partition of a closed tab that a load takes over: a reload of that tab in this tab (ADR 0122). */
export interface TakeOver { editor_session_id: string; journal_partition_id: string }

/** The end of a partition identifier: the revisions of the client that wrote it. */
export function partitionRevisions(revisions: ClientRevisions): string {
  return [revisions.client_contract_revision, revisions.security_policy_revision, revisions.limit_profile_revision]
    .join(":");
}

const ownPartition = (partitionId: string, revisions: ClientRevisions) =>
  partitionId.endsWith(`:${partitionRevisions(revisions)}`);

/**
 * The time of the newest record of a partition: an Author Edit or a decision flight. The times are ISO strings of one
 * length, so they compare as text.
 */
async function newestRecord(database: IDBDatabase, partitionId: string): Promise<string> {
  const records = await requestResult(database.transaction("intents", "readonly").objectStore("intents")
    .getAll(IDBKeyRange.bound([partitionId], [partitionId, []]))) as { created_at?: unknown }[];
  return records.reduce<string>((newest, { created_at: time }) =>
    typeof time === "string" && time > newest ? time : newest, "");
}

/** The newer of two candidates: the newer record, then the higher partition identifier. */
const newerFirst = (a: { newest: string; partitionId: string }, b: { newest: string; partitionId: string }) =>
  a.newest !== b.newest ? (a.newest < b.newest ? 1 : -1) : a.partitionId < b.partitionId ? 1 : -1;

/** The options of a scan: the Current Chapter of the Project read of the load, and the revisions of this client. */
type ScanOptions = { choose: boolean; chapterId?: string | undefined; revisions: ClientRevisions;
  /** The Editor Session of this tab, which has no editor now. The scan examines it with no lock. */
  own?: string | null | undefined };

/** The Chapter of the base of the partition, from its stored Session. */
async function baseChapter(database: IDBDatabase, partitionId: string): Promise<unknown> {
  const base = await requestResult(database.transaction("metadata", "readonly").objectStore("metadata")
    .get(`active_base:${partitionId}`)) as { value?: { chapter_id?: unknown } } | undefined;
  return base?.value?.chapter_id;
}

/**
 * Examines each partition of a closed tab one time (ADR 0122). A partition that this client can take over has the seen
 * mark, the revisions of this client, its base on `chapterId`, and open work. A take-over sends no Set Current Chapter,
 * so the text of a partition on another Chapter goes to local recovery. When `choose` is true, the scan gives the one with the newest
 * record and keeps the text of each other partition in local recovery; when it is false, such partitions wait for a
 * later load. The scan sends nothing.
 */
export async function scanClosedTabs(database: IDBDatabase, cryptoImpl: Crypto, maxJsonStringUtf8Bytes: number,
  { choose, chapterId, revisions, own }: ScanOptions): Promise<TakeOver | undefined> {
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
      if (sessionId !== own && !ends.has(sessionId)) {
        const end = await lockSessionForScan(sessionId);
        if (end === undefined) continue;
        ends.set(sessionId, end);
      }
      locked.push(partition);
    }
    if (locked.length === 0) return undefined;
    // Another scan can mark a partition before this scan has its lock.
    const markedNow = await markedPartitions(database.transaction("metadata", "readonly").objectStore("metadata"));
    const candidates = locked.filter((partition) => !markedNow.has(partition.journal_partition_id));
    for (const [sessionId, end] of ends) {
      if (candidates.some((partition) => partition.editor_session_id === sessionId)) continue;
      ends.delete(sessionId);
      end();
    }
    const found: Examined[] = [];
    const takeable: (Examined & TakeOver & { newest: string })[] = [];
    for (const { journal_partition_id: partitionId, editor_session_id } of candidates) {
      const examined = await examinePartition(database, partitionId, cryptoImpl, maxJsonStringUtf8Bytes);
      if (examined === undefined) continue;
      if (ownPartition(partitionId, revisions) && await partitionSeen(database, partitionId)
        && chapterId !== undefined && await baseChapter(database, partitionId) === chapterId
        && (examined.authorWork || await partitionDecisionWork(database, partitionId) === "open")) {
        takeable.push({ partitionId, texts: examined.texts, newest: await newestRecord(database, partitionId),
          editor_session_id, journal_partition_id: partitionId });
      } else {
        found.push({ partitionId, texts: examined.texts });
      }
    }
    takeable.sort(newerFirst);
    const chosen = choose ? takeable[0] : undefined;
    if (chosen !== undefined) found.push(...takeable.slice(1));
    if (found.length > 0) await writeRetained(database, found);
    return chosen && { editor_session_id: chosen.editor_session_id, journal_partition_id: chosen.partitionId };
  } finally {
    for (const end of ends.values()) end();
  }
}

type Examined = { partitionId: string; texts: EarlierJournalText[] };

/** Writes the rows and then the mark `scanned` of each partition that has no mark yet, in one transaction. */
async function writeRetained(database: IDBDatabase, found: readonly Examined[]): Promise<void> {
  const transaction = database.transaction("metadata", "readwrite");
  const metadata = transaction.objectStore("metadata");
  // A scan of another page that marked the partition in the meantime wrote the same rows.
  for (const { partitionId, texts } of found) {
    if (await requestResult(metadata.getKey(partitionMarkKey(partitionId))) !== undefined) continue;
    for (const text of texts) metadata.put({ key: earlierJournalKey(text), value: text });
    metadata.put({ key: partitionMarkKey(partitionId), value: { by: "scanned" } satisfies PartitionMark });
  }
  await transactionResult(transaction);
}

/**
 * Examines the closed tabs (`scanClosedTabs`). With `choose`, it takes the lock of the chosen Session after the scan
 * ends its own locks, so the lock waits only for the scans of other tabs, and it reads the partition again. It gives
 * the Session that the load opens as a reload of that tab. A failure takes none and changes no partition.
 */
export async function takeOverClosedTab(database: IDBDatabase, cryptoImpl: Crypto, maxJsonStringUtf8Bytes: number,
  options: ScanOptions): Promise<TakeOver | undefined> {
  const chosen = await scanClosedTabs(database, cryptoImpl, maxJsonStringUtf8Bytes, options).catch(() => undefined);
  if (chosen === undefined || !await lockStoredEditorSession(chosen.editor_session_id)) return undefined;
  if (await canTakeOver(database, chosen.journal_partition_id, cryptoImpl, maxJsonStringUtf8Bytes).catch(() => false)) {
    return chosen;
  }
  releaseEditorSession(chosen.editor_session_id);
  return undefined;
}

/**
 * The second read of a take-over, with the lock of its Session: the partition has no mark and has open work. Another
 * tab can mark it, or take it, send all, and close, between the scan and the lock.
 */
async function canTakeOver(database: IDBDatabase, partitionId: string, cryptoImpl: Crypto,
  maxJsonStringUtf8Bytes: number): Promise<boolean> {
  if (await requestResult(database.transaction("metadata", "readonly").objectStore("metadata")
    .getKey(partitionMarkKey(partitionId))) !== undefined) return false;
  const examined = await examinePartition(database, partitionId, cryptoImpl, maxJsonStringUtf8Bytes);
  return examined !== undefined && (examined.authorWork || await partitionDecisionWork(database, partitionId) === "open");
}

/**
 * Tells if the next load gets the same end as `error`, the end of a step of a take-over that did not open: the answer
 * 404 with the problem `resource_unavailable` (the Server does not have the Session), or a check of an answer or of the
 * Journal, which the client throws as a plain `Error`. The error of an HTTP answer has its status and its body text, and
 * the problem code is the `code` of that body. Each other error is transient: another HTTP answer (a 409 or a 422 of a
 * Challenge, a 5xx, a proxy page with no problem), a request with no answer (`TypeError`), a `DOMException` (an abort, a
 * time-out, an IndexedDB or storage error), and an unknown error or no error. A wrong transient class costs one more
 * attempt at each new tab, and a wrong repeat class stops the send of the work for ever.
 */
export function endRepeats(error: unknown): boolean {
  if (error instanceof StoryOSProtocolError) {
    if ((error.status as number | undefined) !== 404) return false;
    try {
      return (JSON.parse(error.responseBody as string) as { code?: unknown })?.code === "resource_unavailable";
    } catch {
      return false;
    }
  }
  return error instanceof Error && Object.getPrototypeOf(error) === Error.prototype;
}

/**
 * Ends a take-over that did not open (ADR 0122). After an end that the next load repeats (`endRepeats`), the text of
 * the partition goes to local recovery with its mark; after a transient end, nothing is written, and the next new tab
 * takes the partition over again. The lock of the Session ends in each case.
 */
export async function endTakeOver(openDatabase: () => Promise<IDBDatabase>, taken: TakeOver, error: unknown,
  cryptoImpl: Crypto, maxJsonStringUtf8Bytes: number): Promise<void> {
  try {
    if (endRepeats(error)) {
      const database = await openDatabase();
      try {
        await retainTakenWork(database, taken.journal_partition_id, cryptoImpl, maxJsonStringUtf8Bytes);
      } finally {
        database.close();
      }
    }
  } catch {
    // The partition stays for a later load.
  } finally {
    releaseEditorSession(taken.editor_session_id);
  }
}

/**
 * A taken Session whose open ends in a way that the next load repeats: its text goes to local recovery and the
 * partition gets the mark `scanned`, so no later load takes it. A partition whose rows the client cannot read keeps no
 * mark, so that no mark hides its work.
 */
export async function retainTakenWork(database: IDBDatabase, partitionId: string, cryptoImpl: Crypto,
  maxJsonStringUtf8Bytes: number): Promise<void> {
  const examined = await examinePartition(database, partitionId, cryptoImpl, maxJsonStringUtf8Bytes);
  if (examined !== undefined) await writeRetained(database, [{ partitionId, texts: examined.texts }]);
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
  return await partitionDecisionWork(database, partitionId) !== "none";
}

/**
 * The decision work of a partition, in one read: `open` for a decision flight or an unresolved Withdrawal that a
 * take-over can send, `recovery` when it has only rows of local recovery, and `none`.
 */
export async function partitionDecisionWork(database: IDBDatabase, partitionId: string):
  Promise<"open" | "recovery" | "none"> {
  const metadata = database.transaction("metadata", "readonly").objectStore("metadata");
  const rows = (prefix: string) => requestResult(metadata.getAll(IDBKeyRange.bound(
    `${prefix}${partitionId}:`, `${prefix}${partitionId}:\uffff`)));
  const [acceptances, rejections, withdrawals, retained] = await Promise.all([rows("acceptance:"),
    rows("rejection:"), rows("withdraw:"), rows(recoveryPrefix)]) as [unknown[], unknown[],
    { settlement?: unknown }[], unknown[]];
  if (acceptances.length + rejections.length > 0 || withdrawals.some((row) => row.settlement === "unresolved")) {
    return "open";
  }
  return retained.length > 0 ? "recovery" : "none";
}

/**
 * Ends a copy to a new Session in one transaction: the stored partition gets the mark `left` with the new Session, the
 * mark `copying` of the new partition goes, and the text that the copy did not send goes to local recovery (`kept`). A
 * stop before it keeps the stored Session with no mark.
 */
export async function endSessionCopy(database: IDBDatabase, storedPartitionId: string,
  to: { editor_session_id: string; journal_partition_id: string }, kept: readonly OpenProposalText[] = []): Promise<void> {
  const transaction = database.transaction("metadata", "readwrite");
  const metadata = transaction.objectStore("metadata");
  for (const text of kept) metadata.put({ key: openProposalKey(text), value: text });
  metadata.put({ key: partitionMarkKey(storedPartitionId), value: { by: "left", to } satisfies PartitionMark });
  metadata.delete(partitionMarkKey(to.journal_partition_id));
  await transactionResult(transaction);
}

/**
 * Runs when the page has the lock of the stored Session `editorSessionId`, before each decision of the open. It removes
 * the mark `scanned` and the rows of a scan from the partition of this client in `partitionPrefix`: the tab was not
 * closed. It gives the Session that the load goes on in: the target of a transfer of the version 5 rows
 * (`recordSessionTransfer`), or the Session that a partition left for (`endSessionCopy`). That Session is "unavailable"
 * when it has the mark `retained` or `copying`, and the load then has no stored Session. A Session with the mark
 * `left` gives its own next Session at the next call. `chapterId` is the Chapter of the base of the partition.
 */
export async function takeStoredSession(database: IDBDatabase, editorSessionId: string, partitionPrefix: string,
  revisions: ClientRevisions): Promise<{ next?: string | undefined; chapterId: unknown }> {
  const transaction = database.transaction("metadata", "readwrite");
  const metadata = transaction.objectStore("metadata");
  const [marks, transfer, bases] = await Promise.all([requestResult(metadata.getAll(IDBKeyRange.bound(
    partitionMarkKey(partitionPrefix), `${partitionMarkKey(partitionPrefix)}\uffff`))) as
    Promise<{ key: string; value: PartitionMark }[]>, sessionTransferTarget(metadata, editorSessionId),
    requestResult(metadata.getAll(IDBKeyRange.bound(`active_base:${partitionPrefix}`, `active_base:${partitionPrefix}\uffff`))) as
      Promise<{ key: string; value?: { chapter_id?: unknown } }[]>]);
  for (const mark of marks) {
    // A partition of other revisions is not the partition that this client opens, so its rows stay.
    if (mark.value.by !== "scanned" || !ownPartition(mark.key.slice(MARK_PREFIX.length), revisions)) continue;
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
  return { next, chapterId: bases.find(({ key }) => ownPartition(key, revisions))?.value?.chapter_id };
}
