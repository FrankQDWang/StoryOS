import type { ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { untilAnswered } from "./command-tries.ts";
import type { RunIds } from "./message-send.ts";
import type { PageTimers } from "./page-timers.ts";
import { isProjectDeleted } from "./project-deleted.ts";
import type { NetworkEvents } from "./retry-pauses.ts";
import { freezeRunControl, readRunControl, runControlKey, runControlOf, submitRunControl, type RunControlIntent }
  from "./run-control-intent.ts";

/** The answer to 停止 of a Run. `conflicted`: the Run ended before it. */
export type StopAnswer = "cancelled" | "conflicted" | { refusal: unknown };

/** 停止 of the Runs of one Project. Each goes on until its answer, also when the author left the Run. */
export interface RunStops {
  /** Goes on with the ones of an earlier page view. */
  start(): void;
  stop(run: RunIds): void;
  /** True from 停止 of the Run until `ended`, or until the Server refuses it. */
  has(runId: string | undefined): boolean;
  /** The page has the end of the Run, so 停止 of it is complete. */
  ended(runId: string): void;
}

export const runStopsKey = (scope: ProjectScope) => `run_stops:${scope.owner_user_id}:${scope.project_id}`;

type Stop = { readonly intent: RunControlIntent; answered: boolean; readonly loop: AbortController;
  readonly request: AbortController };

export function createRunStops({ scope, baseUrl, fetchImpl, cryptoImpl, timers, storage, network, ending, onAnswer,
  reportError }: {
  scope: ProjectScope; baseUrl: string; fetchImpl: typeof fetch; cryptoImpl: Crypto; timers: PageTimers;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">; network: NetworkEvents;
  /** The end of the page view. A request on its way stays: the next page view sends it again. */
  ending: AbortSignal;
  onAnswer: (run: RunIds, answer: StopAnswer) => Promise<void>;
  reportError: (error: unknown) => void;
}): RunStops {
  let kept = readStops(storage, scope);
  const stops = new Map<string, Stop>();
  ending.addEventListener("abort", () => { for (const { loop } of stops.values()) loop.abort(); }, { once: true });

  /** Keeps each 停止 with no answer for a reload. A refused write loses them only for a reload. */
  const keep = () => {
    const open = [...kept, ...[...stops.values()].filter(({ answered }) => !answered).map(({ intent }) => intent)];
    try {
      if (open.length === 0) storage.removeItem(runStopsKey(scope));
      else if (!isProjectDeleted(scope.project_id)) storage.setItem(runStopsKey(scope), JSON.stringify(open));
      // An earlier release kept 停止 in the place of a steering input. It is in `open` now.
      if (readRunControl(scope, storage)?.kind === "cancel") storage.removeItem(runControlKey(scope));
    } catch {
      // The page has them.
    }
  };
  const go = async (intent: RunControlIntent, first: boolean) => {
    const stop: Stop = { intent, answered: false, loop: new AbortController(), request: new AbortController() };
    stops.set(intent.runId, stop);
    keep();
    const end = await untilAnswered((limited) => submitRunControl({ scope, baseUrl, fetchImpl: limited }, intent),
      { fetchImpl, signal: stop.loop.signal, request: stop.request.signal, timers, network, first });
    if (end === undefined) return;
    stop.answered = true;
    if ("error" in end) stops.delete(intent.runId);
    keep();
    await onAnswer({ run_id: intent.runId, conversation_id: intent.conversationId }, "error" in end ? { refusal: end.error }
      : end.answer.effect.kind === "conflicted" ? "conflicted" : "cancelled");
  };
  return {
    start() {
      const before = kept;
      kept = [];
      for (const intent of before) void go(intent, false).catch(reportError);
    },
    stop(run) {
      if (!stops.has(run.run_id)) void go(freezeRunControl({ scope, cryptoImpl }, run, { kind: "cancel" }), true).catch(reportError);
    },
    has: (runId) => runId !== undefined && stops.has(runId),
    ended(runId) {
      const stop = stops.get(runId);
      if (stop === undefined) return;
      stops.delete(runId);
      stop.loop.abort();
      stop.request.abort();
      keep();
    },
  };
}

function readStops(storage: Pick<Storage, "getItem">, scope: ProjectScope): RunControlIntent[] {
  let stored: unknown;
  try {
    stored = JSON.parse(storage.getItem(runStopsKey(scope)) ?? "[]");
  } catch {
    // A value that is not valid has no 停止.
  }
  return [...(Array.isArray(stored) ? stored : []).map((value) => runControlOf(value, scope)), readRunControl(scope, storage)]
    .filter((intent) => intent?.kind === "cancel");
}
