import type { ChallengeAdmissionTimers } from "./challenge-admission-wait.ts";
import { createRetryPauses } from "./retry-pauses.ts";

/** What a step gives: another step can follow, the Server gave no answer, or there is nothing to do now. */
export type LaneStep = "next" | "no_answer" | "rest";

/** Work that goes one step after the other. After no answer, the same step goes again after 250 ms to 5 s (ADR 0159). */
export interface SaveLane {
  /** Runs the steps. A lane that waits after no answer goes on waiting. */
  wake(): void;
  /** Runs the steps now, also when the lane waits after no answer. */
  now(): void;
  /** Resolves when the lane rests, or when it waits after no answer. */
  rests(): Promise<void>;
  /** A step that runs ends, and no other step follows. */
  close(): void;
}

export function createSaveLane(step: () => Promise<LaneStep>, timers: ChallengeAdmissionTimers): SaveLane {
  const pauses = createRetryPauses(timers);
  let runs = false;
  let waits = false;
  let asked = false;
  let closed = false;
  let waiters: (() => void)[] = [];
  const rest = () => {
    const ended = waiters;
    waiters = [];
    for (const end of ended) end();
  };
  const run = async () => {
    runs = true;
    try {
      // The caller ends its own step first.
      await undefined;
      for (let more = true; more && !closed;) {
        asked = false;
        const end = await step();
        if (end === "no_answer") {
          waits = true;
          rest();
          await pauses.wait();
          waits = false;
        } else {
          pauses.restart();
          more = end === "next" || asked;
        }
      }
    } finally {
      runs = false;
      rest();
    }
  };
  const wake = () => {
    asked = true;
    if (!runs && !closed) void run();
  };
  return {
    wake,
    now() {
      if (waits) {
        waits = false;
        pauses.restart();
        pauses.end();
      } else wake();
    },
    rests: () => runs && !waits && !closed ? new Promise((resolve) => { waiters.push(resolve); }) : Promise.resolve(),
    close() {
      closed = true;
      pauses.close();
      rest();
    },
  };
}
