import { StoryOSProtocolError } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ProjectScope, Release1ProtocolProfile } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { SECURITY_POLICY_REVISION } from "./client-identity.ts";
import type { JournalPartition } from "./editor-types.ts";
import { requestResult, transactionResult } from "./indexed-db-request.ts";
import { examinePartition, retainPartitionTexts } from "./journal-version-5-upgrade.ts";
import { earlierJournalKey, openProposalKey, partitionMarkKey, type EarlierJournalText, type OpenProposalText }
  from "./local-recovery-record.ts";

// The Local Edit Journal has a partition for each Editor Session. The tab that edits a Project goes on in the one
// Session whose name this browser stores (ADR 0166), so the text of each other partition goes into the recovery list.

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

/** The end of a partition identifier: the revisions of the client that wrote it. */
export function partitionRevisions(revisions: ClientRevisions): string {
  return [revisions.client_contract_revision, revisions.security_policy_revision, revisions.limit_profile_revision]
    .join(":");
}

const ownPartition = (partitionId: string, revisions: ClientRevisions) =>
  partitionId.endsWith(`:${partitionRevisions(revisions)}`);

/**
 * Tells if the next load gets the same end as `error`, the end of a step of an open that did not end ready: the answer
 * 404 with the problem `resource_unavailable` (the Server does not have the Session), or a check of an answer or of the
 * Journal, which the client throws as a plain `Error`. The error of an HTTP answer has its status and its body text, and
 * the problem code is the `code` of that body. Each other error is transient: another HTTP answer (a 409, a 422, a
 * 5xx, a proxy page with no problem), a request with no answer (`TypeError`), a `DOMException` (an abort, a
 * time-out, an IndexedDB or storage error), and an unknown error or no error. A wrong transient class costs one more
 * attempt at each load, and a wrong repeat class stops the send of the work for ever.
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

/** Tells if the partition has a decision flight or an unresolved Withdrawal, which a load can send. */
export async function partitionHasOpenDecision(database: IDBDatabase, partitionId: string): Promise<boolean> {
  const metadata = database.transaction("metadata", "readonly").objectStore("metadata");
  const rows = (prefix: string) => requestResult(metadata.getAll(IDBKeyRange.bound(
    `${prefix}${partitionId}:`, `${prefix}${partitionId}:\uffff`)));
  const [acceptances, rejections, withdrawals] = await Promise.all([rows("acceptance:"), rows("rejection:"),
    rows("withdraw:")]) as [unknown[], unknown[], { settlement?: unknown }[]];
  return acceptances.length + rejections.length > 0 || withdrawals.some((row) => row.settlement === "unresolved");
}

/** The Chapter of the base of the partition of this client in the Editor Session `editorSessionId`. */
export async function chapterOfSession(database: IDBDatabase, scope: ProjectScope, editorSessionId: string,
  revisions: ClientRevisions): Promise<unknown> {
  const prefix = `active_base:${scope.owner_user_id}:${scope.project_id}:${editorSessionId}:`;
  const bases = await requestResult(database.transaction("metadata", "readonly").objectStore("metadata")
    .getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`))) as { key: string; value?: { chapter_id?: unknown } }[];
  return bases.find(({ key }) => ownPartition(key, revisions))?.value?.chapter_id;
}

/** Writes the rows of the text that a new Editor Session does not send. */
export async function writeKeptTexts(database: IDBDatabase, kept: readonly (OpenProposalText | EarlierJournalText)[]):
  Promise<void> {
  if (kept.length === 0) return;
  const transaction = database.transaction("metadata", "readwrite");
  for (const text of kept) {
    transaction.objectStore("metadata").put({ value: text,
      key: text.disposition === "retained_from_open_proposal" ? openProposalKey(text) : earlierJournalKey(text) });
  }
  await transactionResult(transaction);
}

/**
 * Puts the text of each partition into the recovery list, but not of the Editor Session `except`. A browser with no
 * stored name of a Session does it one time: the partitions are of tabs of an earlier client. A partition with a mark
 * has its text in the list or in a later partition.
 */
export async function retainEarlierPartitions(database: IDBDatabase, cryptoImpl: Crypto, maxJsonStringUtf8Bytes: number,
  except?: string): Promise<void> {
  const read = database.transaction(["partitions", "metadata"], "readonly");
  const prefix = partitionMarkKey("");
  const [partitions, marks] = await Promise.all([
    requestResult(read.objectStore("partitions").getAll()) as Promise<JournalPartition[]>,
    requestResult(read.objectStore("metadata").getAllKeys(IDBKeyRange.bound(prefix, `${prefix}\uffff`))),
  ]);
  const marked = new Set(marks.map((key) => String(key).slice(prefix.length)));
  await retainPartitionTexts(database, partitions.filter((partition) => partition.editor_session_id !== except
    && !marked.has(partition.journal_partition_id)).map((partition) => partition.journal_partition_id), cryptoImpl,
  maxJsonStringUtf8Bytes);
}

/**
 * Puts the text of the Editor Session `editorSessionId`, which never opens again, into the recovery list. False when the
 * client cannot read a partition of it: the Session then stays, so that nothing hides its text.
 */
export async function retainSession(database: IDBDatabase, editorSessionId: string, cryptoImpl: Crypto,
  maxJsonStringUtf8Bytes: number): Promise<boolean> {
  const partitions = (await requestResult(database.transaction("partitions", "readonly").objectStore("partitions")
    .getAll()) as JournalPartition[]).filter((partition) => partition.editor_session_id === editorSessionId)
    .map((partition) => partition.journal_partition_id);
  for (const partitionId of partitions) {
    if (await examinePartition(database, partitionId, cryptoImpl, maxJsonStringUtf8Bytes) === undefined) return false;
  }
  await retainPartitionTexts(database, partitions, cryptoImpl, maxJsonStringUtf8Bytes);
  return true;
}
