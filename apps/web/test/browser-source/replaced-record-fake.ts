import { act } from "react";
import type { RequestReference, RequestSnapshot } from "../../src/assistant-request-record.ts";
import type { ReplacedVersionsSource } from "../../src/replaced-answer-candidates.ts";

// The request record of the panel is the one owner of the versions that a 重新生成 replaces. The display tests give a
// fake record with the facts that `replacedVersions` reads.
const NEW_RUN = "018f0000-0000-7001-8000-000000240c01";
export type RecordState = Pick<RequestSnapshot, "reference" | "shownSend" | "sending" | "exitsLocked"
  | "stopped">;

export function fakeRecord(state: RecordState) {
  const listeners = new Set<() => void>();
  let current = state;
  const source: ReplacedVersionsSource = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot: () => current as RequestSnapshot,
  };
  return { source, set: (next: RecordState) => act(() => { current = next; for (const listener of listeners) listener(); }) };
}

export const turn = (fields: Partial<RequestReference>) => ({ scope: { owner_user_id: "", project_id: "" },
  message: "Help.", chapterId: "", correlationId: "", ...fields }) as RequestReference;
export const SHOWN = (runId: string): RecordState => ({ reference: turn({ runId }), shownSend: undefined,
  sending: false, exitsLocked: false });
/** A 重新生成 that waits for the save or for a decision of the page: the panel shows it, and its send has not started. */
export const WAITING = (runId: string): RecordState => ({ reference: turn({ runId }),
  shownSend: turn({ versions: [runId], versionOf: runId }), sending: false, exitsLocked: false });
/** The send of the 重新生成 goes. */
export const CLICKED = (runId: string): RecordState => ({ reference: turn({ runId }),
  shownSend: turn({ versions: [runId], versionOf: runId }), sending: true, exitsLocked: true });
/** 停止 of a 重新生成: the earlier version shows, and the key of the 重新生成 has no outcome yet, or `admitted`. */
export const STOPPED = (runId: string, admitted?: boolean): RecordState => ({ ...SHOWN(runId),
  stopped: { versions: [runId], ...(admitted === undefined ? {} : { admitted }) } });
export const ADMITTED = (runId: string): RecordState => ({ reference: turn({ runId: NEW_RUN,
  versions: [runId, NEW_RUN], versionOf: runId }), shownSend: undefined, sending: false, exitsLocked: false });
