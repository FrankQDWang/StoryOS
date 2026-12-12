import { StoryOSProtocolError } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { GetAgentRunResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { settledRun } from "./assistant-run-outcome.ts";
import type { TimerHandle } from "./challenge-admission-wait.ts";

/** The target of the page events `pagehide` and `pageshow`. */
export type PageEvents = Pick<EventTarget, "addEventListener" | "removeEventListener">;

/** The timers of the follow. */
export type FollowTimers = {
  setTimeoutImpl: (callback: () => void, timeout: number) => TimerHandle;
  clearTimeoutImpl: (timer: TimerHandle) => void;
};

/** P1 of #2075: the panel tries again by itself. */
export const RESULT_UNCONFIRMED_SENTENCE = "无法确认请求结果，请稍后检查。";
/** P2 of #2075: the Server refused the session with the status 401 (ADR 0112). */
export const SESSION_EXPIRED_SENTENCE = "登录状态已过期，请重新加载页面。";
/**
 * P3 of #2075: the Server cannot give the Run. The follow stops, and a reload of the page reads the Run again. The
 * sentence names no `新对话`, because a Run that is not settled keeps that exit locked (#2177).
 */
export const RESULT_UNREADABLE_SENTENCE = "请求结果暂不可读取，请重新加载页面。";

/** The time with no byte after which the panel closes a Run Watch and does the recovery (ADR 0112). */
const SILENCE_MS = 40_000;
/** The first wait before a read again after a failure. It doubles to `LAST_WAIT_MS`. */
export const FIRST_WAIT_MS = 1_000;
export const LAST_WAIT_MS = 8_000;

/**
 * The sentence of a failed step, and whether the follow tries again, by the HTTP status. The follow tries again only
 * after no answer, the status 429, and a status 5xx. Each other status stops the follow.
 */
export function failureOf(error: unknown): { sentence: string; again: boolean } {
  const status = error instanceof StoryOSProtocolError ? error.status : undefined;
  if (status === undefined || status === 429 || status >= 500) {
    return { sentence: RESULT_UNCONFIRMED_SENTENCE, again: true };
  }
  return { sentence: status === 401 ? SESSION_EXPIRED_SENTENCE : RESULT_UNREADABLE_SENTENCE, again: false };
}

/**
 * The waits before each read again after failures in sequence: 1 s, doubled for each failure to a limit of 8 s
 * (ADR 0112). `reset` starts the sequence again after an answer.
 */
export function retryWaits(): { next: () => number; reset: () => void } {
  let wait = FIRST_WAIT_MS;
  return {
    next: () => {
      const ms = wait;
      wait = Math.min(wait * 2, LAST_WAIT_MS);
      return ms;
    },
    reset: () => { wait = FIRST_WAIT_MS; },
  };
}

/**
 * Gives a fetch that calls `heard` for each part of a response body that the page reads, so that each part starts the
 * 40 seconds again (ADR 0112).
 */
export function hearing(fetchImpl: typeof fetch, heard: () => void): typeof fetch {
  return async (input, init) => {
    const response = await fetchImpl(input, init);
    if (!response.ok || response.body === null) return response;
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(part, controller) {
        heard();
        controller.enqueue(part);
      },
    }));
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}

/** The outcome of a Run read for the first read of a record and a run control: an answer, a failure, or no read. */
export type ReadOutcome = "answer" | "failure" | "none";

/**
 * A request for a Run read. `share` (the first read of a record) gets the outcome of an open read. `fresh` (a run
 * control) gets a read that started after the request. `admission` (the admitted send) asks for no read when the
 * follow has an applied answer, and else is `share`. The follow opens a Run Watch only after an applied answer.
 */
export type ReadRequest = "share" | "fresh" | "admission";

/** The follow of one request record: the one owner of its Run reads and of its Run Watch (ADR 0112). */
export type Follow = {
  /**
   * Asks for a Run read. The follow ends an open Run Watch or a wait, reads the Run, and opens a new Run Watch for a
   * Run that works. Between `pagehide` and `pageshow`, the request waits for the read at `pageshow`. After the end,
   * the follow sends no request. The outcome comes when the follow applied the answer, with no wait for its Proposal
   * reads.
   */
  read: (request: ReadRequest) => Promise<ReadOutcome>;
  /** Ends the follow. The end is final. */
  close: () => void;
};

/** The follow of a record that has no follow of its own: it sends no request. */
export const ENDED_FOLLOW: Follow = { read: () => Promise.resolve("none"), close: () => {} };

/**
 * Starts the follow of a request record. The follow is in one step at a time: a Run read, an open Run Watch, a wait,
 * no request (`idle`), or the end (the Run settled, a stop, or the close). When a step ends, the follow aborts its
 * request, and an outcome of a step that is not the step in progress changes nothing (ADR 0112).
 * A Run read that found a Run that works opens the Run Watch. A Run Watch that gave an event and then ended or gave no
 * byte for 40 seconds starts a read at once. A failed read or open, an answer that `check` refused, and a Run Watch
 * that gave no event wait 1 s, doubled to 8 s, and then read the Run. An event sets the wait back to 1 s. Each status
 * other than 429 and 5xx stops the follow. `pagehide` ends the step, and `pageshow` reads the Run. A follow that
 * starts between `pagehide` and `pageshow` starts in that state.
 */
export function followRequest({ page, timers, start, hidden: startHidden, read, check, apply, watch, fail }: {
  page: PageEvents;
  timers: FollowTimers;
  /** `watch` after an applied answer of a Run that works, `idle` before the first read, `end` after a settled Run. */
  start: "watch" | "idle" | "end";
  /** True when the follow starts between `pagehide` and `pageshow`: a start `watch` waits for `pageshow`. */
  hidden: boolean;
  /** The Run read, with the search of the Run ID when the record has none. `undefined` when no Run was found. */
  read: (signal: AbortSignal) => Promise<GetAgentRunResponse | undefined>;
  /** True when the answer is of the Project, the Run, and the Conversation of the record that the panel shows now. */
  check: (run: GetAgentRunResponse) => boolean;
  /** Shows a checked answer. Its Proposal reads continue after this, and they change no step. */
  apply: (run: GetAgentRunResponse) => void;
  /** Opens the Run Watch, calls `onBytes` for each part of the response, and gives each event to `onAnswer`. */
  watch: (signal: AbortSignal, onAnswer: (run: GetAgentRunResponse) => void, onBytes: () => void) => Promise<void>;
  /** Shows the failure of a step: P1, P2, or P3 by its status. */
  fail: (failure: unknown) => void;
}): Follow {
  let hidden = startHidden;
  let state: "read" | "watch" | "wait" | "idle" | "hidden" | "end" = hidden && start === "watch" ? "hidden" : start;
  let turn = 0;
  const waits = retryWaits();
  // True after the follow applied an answer of the Run.
  let answered = start === "watch" || start === "end";
  const { setTimeoutImpl, clearTimeoutImpl } = timers;
  let timer: TimerHandle | undefined;
  let quiet: TimerHandle | undefined;
  const clear = (handle: TimerHandle | undefined) => { if (handle !== undefined) clearTimeoutImpl(handle); };
  let controller = new AbortController();
  // The outcome of the read in progress, and of the last read, which an ended read gives to its requests.
  let reading: Promise<ReadOutcome> | undefined;
  let latest: Promise<ReadOutcome> | undefined;
  // The requests for a read that wait for `pageshow`.
  let shown: { outcome: Promise<ReadOutcome>; give: (outcome: Promise<ReadOutcome>) => void } | undefined;
  const step = (next: typeof state) => {
    const mine = ++turn;
    clear(timer);
    clear(quiet);
    controller.abort();
    controller = new AbortController();
    state = next;
    reading = undefined;
    return { live: () => mine === turn, signal: controller.signal };
  };
  const failed = (error: unknown) => {
    if (failureOf(error).again) {
      const ms = waits.next();
      step("wait");
      timer = setTimeoutImpl(() => void readStep(), ms);
    } else step("end");
    fail(error);
  };
  const applied = (run: GetAgentRunResponse) => {
    answered = true;
    apply(run);
  };
  const readStep = (): Promise<ReadOutcome> => {
    const { live, signal } = step("read");
    const ended = (): Promise<ReadOutcome> | ReadOutcome => latest !== outcome && latest !== undefined ? latest : "none";
    const outcome: Promise<ReadOutcome> = read(signal).then((run) => {
      if (!live()) return ended();
      if (run === undefined) {
        step("idle");
        return "none";
      }
      if (!check(run)) {
        failed(undefined);
        return "failure";
      }
      applied(run);
      // An answer of a settled Run ends the follow. `apply` can hide the page or end the follow (rule 6 of #2150).
      if (settledRun(run)) step("end");
      else if (live()) open();
      return "answer";
    }, (error: unknown) => {
      if (!live()) return ended();
      failed(error);
      return "failure";
    });
    reading = latest = outcome;
    return outcome;
  };
  const open = () => {
    const { live, signal } = step("watch");
    let evented = false;
    const silent = () => {
      clear(quiet);
      quiet = setTimeoutImpl(() => { if (live()) ended(undefined); }, SILENCE_MS);
    };
    // A Run Watch that gave an event was lost, so the read starts at once. One with no event is a failed open.
    const ended = (error: unknown) => {
      if (evented) void readStep();
      else failed(error);
    };
    silent();
    watch(signal, (run) => {
      // An answer that the check refused is not an event.
      if (!live() || !check(run)) return;
      evented = true;
      waits.reset();
      applied(run);
      if (settledRun(run)) step("end");
    }, () => { if (live()) silent(); }).then(() => { if (live()) ended(undefined); }, (error: unknown) => {
      if (live()) ended(error);
    });
  };
  const hide = () => {
    hidden = true;
    if (state === "read" || state === "watch" || state === "wait") step("hidden");
  };
  const show = () => {
    hidden = false;
    if (state !== "hidden") return;
    const outcome = readStep();
    shown?.give(outcome);
    shown = undefined;
  };
  const close = () => {
    step("end");
    shown?.give(Promise.resolve("none"));
    shown = undefined;
    page.removeEventListener("pagehide", hide);
    page.removeEventListener("pageshow", show);
  };
  page.addEventListener("pagehide", hide);
  page.addEventListener("pageshow", show);
  if (state === "watch") open();
  return {
    read: (request) => {
      if (state === "end") return Promise.resolve("none");
      if (request === "admission" && answered) return Promise.resolve("answer");
      if (hidden) {
        // The step ends, and the request gets the read of `pageshow`.
        if (state !== "hidden") step("hidden");
        if (shown === undefined) {
          let give: (outcome: Promise<ReadOutcome>) => void = () => {};
          const outcome = new Promise<ReadOutcome>((resolve) => { give = (next) => resolve(next); });
          shown = { outcome, give };
        }
        return shown.outcome;
      }
      return state === "read" && request !== "fresh" && reading !== undefined ? reading : readStep();
    },
    close,
  };
}
