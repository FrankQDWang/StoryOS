import { StoryOSProtocolError } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { GetAgentRunResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { settledRun } from "./assistant-run-outcome.ts";

/** P1 of #2075: the panel tries again by itself. */
export const RESULT_UNCONFIRMED_SENTENCE = "无法确认请求结果，请稍后检查。";
/** P2 of #2075: the Server refused the session with the status 401 (ADR 0112 section 6). */
export const SESSION_EXPIRED_SENTENCE = "登录状态已过期，请刷新页面。";
/** P3 of #2075: the Server cannot give the Run. */
export const RESULT_UNREADABLE_SENTENCE = "请求结果暂不可读取，请稍后检查。";

/** The time with no byte after which the panel closes a Run Watch and does the recovery (ADR 0112 section 6). */
const SILENCE_MS = 40_000;
/** The first wait before a read again after a failure. It doubles to `LAST_WAIT_MS`. */
export const FIRST_WAIT_MS = 1_000;
export const LAST_WAIT_MS = 8_000;

/** A failure of the Run read itself, and not of a step after its answer. */
export class RunReadFailure extends Error {
  readonly failure: unknown;
  constructor(failure: unknown) {
    super("The Run read failed.");
    this.failure = failure;
  }
}

/** The sentence of a failed Run read or open, and whether the panel tries again, by the HTTP status. */
function failureOf(error: unknown): { sentence: string; again: boolean } {
  const status = error instanceof StoryOSProtocolError ? error.status : undefined;
  if (status === 401) return { sentence: SESSION_EXPIRED_SENTENCE, again: false };
  if (status !== undefined && status >= 400 && status < 500 && status !== 429) {
    return { sentence: RESULT_UNREADABLE_SENTENCE, again: false };
  }
  return { sentence: RESULT_UNCONFIRMED_SENTENCE, again: true };
}

/**
 * Gives a fetch that calls `heard` for each part of a response body that the page reads, so that each part starts the
 * 40 seconds again (ADR 0112 section 6).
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

/** True when a read that failed with `error` is sent again: no answer, the status 429, or a status 5xx. */
export function triesAgain(error: unknown): boolean {
  return failureOf(error).again;
}

/** The sentence of a failed read of a Run: by its HTTP status for a failure of the Run read, else P1. */
export function readFailureSentence(error: unknown): string {
  return error instanceof RunReadFailure ? failureOf(error.failure).sentence : RESULT_UNCONFIRMED_SENTENCE;
}

/**
 * Keeps one Run Watch for a Run that works, and does the recovery after its loss or after 40 seconds with no byte
 * (ADR 0112 section 6). The first recovery after a Run Watch that gave an event starts at once. A failure of the Run
 * read or of the open, or a Run Watch that gave no event, waits 1 s, doubled to 8 s, and an event sets the wait back to
 * 1 s. The status 401 and each other status of 400 to 499 except 429 stop the follow. Returns the close.
 */
export function followRun({ start, read, watch, onEvent, onFailure }: {
  /** `watch` when the panel shows an answer of the Run that works, else `read`. */
  start: "watch" | "read";
  /** The Run read of a recovery. It gives the Run answer, or `undefined` when the panel shows the Run no more. */
  read: () => Promise<GetAgentRunResponse | undefined>;
  /**
   * Opens the Run Watch, calls `onBytes` for each part of the response that the page reads, gives each event to
   * `onAnswer`, and ends with the response.
   */
  watch: (signal: AbortSignal, onAnswer: (run: GetAgentRunResponse) => void, onBytes: () => void) => Promise<void>;
  onEvent: (run: GetAgentRunResponse) => void;
  onFailure: (sentence: string) => void;
}): () => void {
  let closed = false;
  let hidden = false;
  let turn = 0;
  let wait = FIRST_WAIT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;
  // Each step gets a new turn, so that an answer of an earlier step changes nothing.
  const step = () => {
    const mine = ++turn;
    clearTimeout(timer);
    clearTimeout(quiet);
    controller?.abort();
    controller = undefined;
    return () => !closed && !hidden && mine === turn;
  };
  const failed = (error: unknown) => {
    step();
    const { sentence, again } = failureOf(error);
    onFailure(sentence);
    if (!again) {
      close();
      return;
    }
    const ms = wait;
    wait = Math.min(wait * 2, LAST_WAIT_MS);
    timer = setTimeout(recover, ms);
  };
  const open = () => {
    const live = step();
    const signal = (controller = new AbortController()).signal;
    let evented = false;
    let settled = false;
    const silent = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => { if (live()) ended(undefined); }, SILENCE_MS);
    };
    // A Run Watch that gave an event was lost, so the recovery starts at once. One with no event is a failed open.
    const ended = (error: unknown) => {
      if (evented) recover();
      else failed(error);
    };
    silent();
    watch(signal, (run) => {
      if (!live()) return;
      evented = true;
      wait = FIRST_WAIT_MS;
      settled = settledRun(run);
      onEvent(run);
    }, () => { if (live()) silent(); }).then(() => { if (live() && !settled) ended(undefined); }, (error: unknown) => { if (live()) ended(error); });
  };
  const recover = () => {
    const live = step();
    read().then((run) => { if (live() && run !== undefined && !settledRun(run)) open(); }, (error: unknown) => {
      if (live()) failed(error instanceof RunReadFailure ? error.failure : error);
    });
  };
  const hide = () => {
    step();
    hidden = true;
  };
  const show = () => {
    if (!hidden) return;
    hidden = false;
    if (!closed) recover();
  };
  const close = () => {
    closed = true;
    step();
    globalThis.removeEventListener("pagehide", hide);
    globalThis.removeEventListener("pageshow", show);
  };
  globalThis.addEventListener("pagehide", hide);
  globalThis.addEventListener("pageshow", show);
  if (start === "watch") open();
  else recover();
  return close;
}
