import { StoryOSProtocolError } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { requestResult, transactionResult } from "./indexed-db-request.ts";
import { recoveryRowKey, type RecoveryRow } from "./local-recovery-record.ts";

// The Local Edit Journal has a partition for each Editor Session. The tab that edits a Project goes on in the one
// Session whose name this browser stores (ADR 0166), so the text of each other partition goes into the recovery list.

/** The revisions of this client in a partition identifier, after the binding of its Editor Session. */
interface ClientRevisions {
  client_contract_revision: string;
  security_policy_revision: string;
  limit_profile_revision: string;
}

/** The end of a partition identifier: the revisions of the client that wrote it. */
export function partitionRevisions(revisions: ClientRevisions): string {
  return [revisions.client_contract_revision, revisions.security_policy_revision, revisions.limit_profile_revision]
    .join(":");
}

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

/** A decision with no result. A record of before #2689 does not name its Chapter. */
export interface OpenDecision { readonly chapter_id?: string }

/**
 * The Acceptances and Rejections of the partition with no result, which a load can send. With `withdrawals`, the Withdrawals
 * with no result too.
 */
export async function openDecisionsOf(database: IDBDatabase, partitionId: string, withdrawals: boolean): Promise<readonly OpenDecision[]> {
  const metadata = database.transaction("metadata", "readonly").objectStore("metadata");
  const rows = (prefix: string) => requestResult(metadata.getAll(IDBKeyRange.bound(
    `${prefix}${partitionId}:`, `${prefix}${partitionId}:\uffff`)));
  const [acceptances, rejections, others] = await Promise.all([rows("acceptance:"), rows("rejection:"),
    withdrawals ? rows("withdraw:") : []]) as [OpenDecision[], OpenDecision[], (OpenDecision & { settlement?: unknown })[]];
  return [...acceptances, ...rejections, ...others.filter((row) => row.settlement === "unresolved")];
}

/** Writes rows of 本地恢复内容 with a text that no page sends. They stay after a crash of the browser. */
export async function writeKeptTexts(database: IDBDatabase, kept: readonly RecoveryRow[]): Promise<void> {
  if (kept.length === 0) return;
  const transaction = database.transaction("metadata", "readwrite", { durability: "strict" });
  for (const text of kept) transaction.objectStore("metadata").put({ key: recoveryRowKey(text), value: text });
  await transactionResult(transaction);
}
