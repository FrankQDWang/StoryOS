import type { PageTimers } from "./page-timers.ts";
import { FIRST_RETRY_PAUSE_MS, longerPause } from "./no-answer.ts";

/** The pauses between the requests of one command that has no result yet (ADR 0159). */
export interface RetryPauses {
  /** Waits for the next, longer pause, which ends at once when the network comes back. */
  wait(): Promise<void>;
  /** An answer came, so the next pause is the first one again. */
  restart(): void;
  /** Ends the pause that runs. */
  end(): void;
  /** Ends the pause that runs and each later one, and no longer listens for the network. */
  close(): void;
}

/** The page, or an event target of a test. */
export type NetworkEvents = Pick<EventTarget, "addEventListener" | "removeEventListener">;

export function createRetryPauses({
  setTimeoutImpl = (callback, timeout) => globalThis.setTimeout(callback, timeout),
  clearTimeoutImpl = (timer) => { globalThis.clearTimeout(timer); },
}: PageTimers = {}, network: NetworkEvents = globalThis): RetryPauses {
  let pause = FIRST_RETRY_PAUSE_MS;
  let closed = false;
  let endRunning: (() => void) | undefined;
  const restart = () => { pause = FIRST_RETRY_PAUSE_MS; };
  const end = () => { endRunning?.(); };
  const online = () => {
    restart();
    end();
  };
  network.addEventListener("online", online);
  return {
    async wait() {
      if (closed) return;
      const length = pause;
      pause = longerPause(pause);
      await new Promise<void>((resolve) => {
        const timer = setTimeoutImpl(resolve, length);
        endRunning = () => {
          clearTimeoutImpl(timer);
          resolve();
        };
      });
      endRunning = undefined;
    },
    restart,
    end,
    close() {
      closed = true;
      network.removeEventListener("online", online);
      end();
    },
  };
}
