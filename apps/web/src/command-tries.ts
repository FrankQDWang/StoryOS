import { DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS, limitedFetch, stoppedFetch } from "./decision-request-limit.ts";
import { historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import { isNoAnswer } from "./no-answer.ts";
import type { PageTimers } from "./page-timers.ts";
import { commandRefusalCode, refusedByAnotherHop } from "./refused-command.ts";
import { createRetryPauses, type NetworkEvents } from "./retry-pauses.ts";

/** No answer of the Server, or the answer of another hop, for example a proxy with a page or a 429. */
export const unanswered = (error: unknown): boolean => isNoAnswer(error) || error instanceof DOMException
  || refusedByAnotherHop(error);

/** The tries of a request that go on until an answer. The end of `signal` ends them, but not a request on its way. */
export interface Tries {
  signal: AbortSignal;
  fetchImpl: typeof fetch;
  /** Its end also ends the request on its way. */
  request?: AbortSignal;
  timers?: PageTimers;
  /** Gives the event `online`. */
  network?: NetworkEvents;
  /** False when a copy of the request can be at the Server already. */
  first?: boolean;
}

/**
 * Sends the same request again until the Server answers, with the limits and the pauses of a save (ADR 0159). `first` of a
 * refusal: no earlier copy went. Gives `undefined` after the end of the tries. `send` gets the `fetch` with its limit.
 */
export async function untilAnswered<Answer>(send: (fetchImpl: typeof fetch) => Promise<Answer>,
  { signal, fetchImpl, request, timers, network, first = true }: Tries)
  : Promise<{ answer: Answer } | { error: unknown; first: boolean } | undefined> {
  const pauses = createRetryPauses(timers, network);
  const stops = request === undefined ? fetchImpl : stoppedFetch(fetchImpl, request);
  signal.addEventListener("abort", pauses.close, { once: true });
  try {
    for (let isFirst = first; !signal.aborted; isFirst = false) {
      try {
        const answer = await send(limitedFetch(stops, isFirst ? DECISION_SEND_LIMIT_MS : DECISION_RETRY_LIMIT_MS, () => {}));
        return signal.aborted ? undefined : { answer };
      } catch (error) {
        if (!signal.aborted && !unanswered(error)) return { error, first: isFirst };
      }
      if (!signal.aborted) await pauses.wait();
    }
    return undefined;
  } finally {
    signal.removeEventListener("abort", pauses.close);
    pauses.close();
  }
}

/** The end of the tries of one command. `lost`: no request got an answer, so only a read can tell the result. */
export type TriesEnd<Answer> = { readonly answer: Answer } | { readonly error: unknown; readonly lost: boolean };

/** The tries of one command, and of the open of a Chapter that a decision waits for. */
export const COMMAND_TRIES = 3;

/**
 * Sends one command that is not text until its result is known (ADR 0164). `send` sends the same request with the
 * same key each time, so the command has one effect. After no answer it goes again with a longer limit, because the Server
 * can drop the work of a stopped request. Then `read` reads the state of the Server, and tells if the read came. After it
 * the Server answers again, and the same request tells if it was applied, and its Author Action.
 */
export async function tryCommand<Answer>(send: (limitMs: number) => Promise<Answer>, read: () => Promise<boolean>)
  : Promise<TriesEnd<Answer>> {
  const once = (limitMs: number) => send(limitMs).then((answer) => ({ answer }), (error: unknown) =>
    ({ error, lost: commandRefusalCode(error) === undefined && !historicalAcknowledgementUnavailable(error) }));
  const isLost = (end: TriesEnd<Answer>) => "lost" in end && end.lost;
  let end: TriesEnd<Answer> = await once(DECISION_SEND_LIMIT_MS);
  for (let tries = 1; tries < COMMAND_TRIES && isLost(end); tries += 1) {
    if (tries === COMMAND_TRIES - 1 && !await read()) return end;
    end = await once(DECISION_RETRY_LIMIT_MS);
  }
  return end;
}
