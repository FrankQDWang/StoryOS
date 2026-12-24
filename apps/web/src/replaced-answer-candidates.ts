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

/** True when a 重新生成 hides the candidates of `proposal`: an open Block edit of a hidden version (ADR 0139). */
export function replacedAway(hidden: readonly string[] | undefined,
  proposal: { kind: string; closure: string; source: { run_id: string } }): boolean {
  return proposal.closure === "open" && hidesProposal(hidden, proposal.source.run_id, proposal.kind !== "block_edit");
}

/** The hidden versions after the outcome of a 重新生成, until the Proposal read of the outcome answers. */
export type OutcomeHidden = { hidden: readonly string[] | undefined; admitted: boolean };

type HeadProposal = { chapter_id: string; closure: string; kind: string; revision_id: string; source: { run_id: string };
  operations: readonly { resolution: string; reservation_state: string }[] };

/**
 * The Proposal heads that an Author Edit of the Chapter expects: each open Proposal with an unresolved Operation. After
 * an admission the Server closed the hidden Proposals (ADR 0139), so they are not heads also before that read.
 */
export function authorEditHeads(proposals: readonly (HeadProposal | undefined)[], chapterId: string,
  { hidden, admitted }: OutcomeHidden): string[] {
  return proposals.flatMap((proposal) => proposal?.chapter_id === chapterId && proposal.closure === "open"
      && proposal.operations.some((item) => item.resolution === "pending" && item.reservation_state === "unresolved")
      && !(admitted && replacedAway(hidden, proposal))
    ? [proposal.revision_id] : []).sort();
}
