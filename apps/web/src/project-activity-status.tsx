import { useEffect, useRef, useState } from "react";

import type { EditorReadyState, ProjectActivityEvent } from "./editor-types.ts";
import { FIRST_RETRY_PAUSE_MS, isNoAnswer, longerPause } from "./no-answer.ts";
import {
  activityStartingPlace,
  consumeOwnedProjectActivity,
  type ActivityTabPosition,
  type ProjectActivitySyncResult,
} from "./project-activity-sync.ts";

export const ACTIVITY_STOPPED_MESSAGE = "活动流无法同步";

export function ProjectActivityStatus({
  workspace,
  baseUrl,
  fetchImpl,
  revisionKey,
  onUnavailable,
  onEvents,
  place,
  stopped,
}: {
  workspace: EditorReadyState | undefined;
  baseUrl: string;
  fetchImpl: typeof fetch;
  revisionKey: string;
  /** Gets the problem code when the stream answered with one, for example `resource_unavailable` after a delete. */
  onUnavailable: (code?: string) => void;
  /** Receives the new events of each consumed result, one time each. */
  onEvents?: ((events: readonly ProjectActivityEvent[]) => void) | undefined;
  /** The place of this tab in the stream. It stays through the change of the editor part, and moves only when the
   * tab gives the events. */
  place: { current: ActivityTabPosition | undefined };
  /** True after a failed read stopped the editor, also when a later read has an answer. */
  stopped: boolean;
}) {
  const onUnavailableRef = useRef(onUnavailable);
  onUnavailableRef.current = onUnavailable;
  const onEventsRef = useRef(onEvents);
  onEventsRef.current = onEvents;
  const [result, setResult] = useState<ProjectActivitySyncResult>();
  useEffect(() => {
    if (workspace === undefined) return;
    const controller = new AbortController();
    // The tab takes its starting place before its first request, and keeps it also when a switch stops that read.
    const placed = place.current !== undefined ? Promise.resolve(place.current)
      : activityStartingPlace(workspace).then((start) => place.current ??= start);
    let pause = FIRST_RETRY_PAUSE_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = (): void => void placed.then((tab) => consumeOwnedProjectActivity(workspace, {
      baseUrl, fetchImpl, signal: controller.signal, tab,
    })).then((next) => {
      if (controller.signal.aborted) return;
      setResult(next);
      if (next.kind === "unavailable") onUnavailableRef.current(next.code);
      else {
        place.current = next.tab;
        onEventsRef.current?.(next.events);
      }
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (!isNoAnswer(error)) return onUnavailableRef.current();
      // A read with no answer is a wait, as a save with no answer is (ADR 0159).
      timer = setTimeout(read, pause);
      pause = longerPause(pause);
    });
    read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [workspace, baseUrl, fetchImpl, revisionKey]);
  const ingest = result !== undefined && result.kind !== "unavailable" ? result.ingest : undefined;
  const lastEventId = result !== undefined && result.kind !== "unavailable"
    ? result.last_event_id ?? "" : "";
  const resync = result?.kind === "resynchronized" ? "applied"
    : result?.kind === "unavailable" ? "unavailable" : "";
  return (
    <small
      data-activity-replay-generation={ingest?.replay_generation ?? ""}
      data-activity-processed-through={ingest?.processed_through_stream_sequence ?? ""}
      data-activity-last-event-id={lastEventId}
      data-activity-resync={resync}
    >
      {stopped ? ACTIVITY_STOPPED_MESSAGE : ""}
    </small>
  );
}
