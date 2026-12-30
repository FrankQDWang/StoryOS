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

/**
 * True when a 重新生成 hides the candidate of `operation`: a hidden version opened its Block edit, which closes, or
 * gave its text, and then its earlier text comes back (ADR 0139).
 */
export function replacedAway(hidden: readonly string[] | undefined,
  proposal: { kind: string; closure: string; source: { run_id: string } }, operation: { text_run_id?: string }): boolean {
  return proposal.closure === "open" && proposal.kind === "block_edit" && [proposal.source.run_id, operation.text_run_id]
    .some((runId) => runId !== undefined && hidden?.includes(runId) === true);
}
