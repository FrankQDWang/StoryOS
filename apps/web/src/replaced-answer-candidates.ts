import { useMemo, useSyncExternalStore } from "react";
import type { AssistantRequestRecord } from "./assistant-request-record.ts";
import { replacedVersions, type ReplacedVersions } from "./assistant-versions.ts";

/** The request record as the editor reads it: the one owner of the versions that a 重新生成 replaces. */
export type ReplacedVersionsSource = Pick<AssistantRequestRecord, "subscribe" | "snapshot">;

const ignoreChanges = () => () => {};
const keyOf = (replaced: ReplacedVersions | undefined) => replaced === undefined ? ""
  : `${replaced.pending ? "pending" : "settled"}:${replaced.runIds.join(",")}`;

/** The versions whose candidates a 重新生成 takes away now; a render follows only a change of them (ADR 0139). */
export function useReplacedVersions(source: ReplacedVersionsSource | undefined): ReplacedVersions | undefined {
  const key = useSyncExternalStore(source?.subscribe ?? ignoreChanges,
    () => keyOf(source === undefined ? undefined : replacedVersions(source.snapshot())));
  return useMemo(() => {
    if (key === "") return undefined;
    const [state = "", runIds = ""] = key.split(":");
    return { pending: state === "pending", runIds: runIds.split(",").filter((runId) => runId !== "") };
  }, [key]);
}

/** True when a 重新生成 takes the candidates of `proposal` away: an open Block edit of a replaced version. */
export function replacedAway(replaced: ReplacedVersions | undefined,
  proposal: { kind: string; closure: string; source: { run_id: string } }): boolean {
  return replaced !== undefined && proposal.kind === "block_edit" && proposal.closure === "open"
    && replaced.runIds.includes(proposal.source.run_id);
}
