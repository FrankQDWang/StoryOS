import { useMemo, useSyncExternalStore } from "react";
import type { AssistantRequestRecord } from "./assistant-request-record.ts";
import { replacedVersions } from "./assistant-versions.ts";

/** The request record as the editor reads it: the one owner of the versions that a 重新生成 replaces. */
export type ReplacedVersionsSource = Pick<AssistantRequestRecord, "subscribe" | "snapshot">;

const ignoreChanges = () => () => {};

/** The versions whose candidates a 重新生成 hides until its outcome; a render follows only a change of them. */
export function useReplacedVersions(source: ReplacedVersionsSource | undefined): readonly string[] | undefined {
  const key = useSyncExternalStore(source?.subscribe ?? ignoreChanges,
    () => source === undefined ? undefined : replacedVersions(source.snapshot())?.join(","));
  return useMemo(() => key === undefined ? undefined : key.split(",").filter((runId) => runId !== ""), [key]);
}

/** True when a 重新生成 hides the candidates of a Proposal of `runId`. It closes no Reversal Proposal (ADR 0139). */
export const hidesProposal = (hidden: readonly string[] | undefined, runId: string, reversal: boolean): boolean =>
  !reversal && hidden?.includes(runId) === true;

type HiddenProposal = { kind: string; closure: string; source: { run_id: string }; bundle_policy: string;
  operations: readonly { operation_id: string; text_run_id?: string }[] };

/**
 * The Operations of `proposal` whose candidates a 重新生成 hides: all of them when a hidden version opened the Block
 * edit, which closes; else each one whose text a hidden version gave, because its earlier text comes back (ADR 0139).
 * The author decides an `atomic` Proposal as one, so it hides as one.
 */
export function replacedOperations(hidden: readonly string[] | undefined, proposal: HiddenProposal): string[] {
  if (hidden === undefined || proposal.closure !== "open" || proposal.kind !== "block_edit") return [];
  const replaced = proposal.operations.filter(({ text_run_id: runId }) => runId !== undefined && hidden.includes(runId));
  const all = hidden.includes(proposal.source.run_id) || proposal.bundle_policy === "atomic" && replaced.length > 0;
  return (all ? proposal.operations : replaced).map((operation) => operation.operation_id);
}
