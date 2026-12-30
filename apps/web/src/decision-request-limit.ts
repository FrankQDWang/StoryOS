/**
 * The longest time of the first request of a command, from its start to the end of its answer (ADR 0164), and of a
 * read of the page.
 */
export const DECISION_SEND_LIMIT_MS = 10_000;
/**
 * The longest time of each later request of the same command. It is larger, because the Server can drop the work of a
 * stopped request before its commit: when each answer takes longer than the limit above, this request still ends it.
 */
export const DECISION_RETRY_LIMIT_MS = 60_000;

/** A `fetch` that `signal`, or the signal of a call, stops: its request ends, also while its body arrives, and its promise is refused. */
export function stoppedFetch(fetchImpl: typeof fetch, signal: AbortSignal): typeof fetch {
  return (input, init) => {
    const request = new AbortController();
    const ended = new AbortController();
    return new Promise<Response>((resolve, reject) => {
      for (const each of [signal, init?.signal]) {
        const stop = () => {
          request.abort(each?.reason);
          reject(each?.reason);
        };
        if (each?.aborted === true) {
          stop();
          return;
        }
        // The signal can be of many requests, so the listener goes with the request.
        each?.addEventListener("abort", stop, { once: true, signal: ended.signal });
      }
      fetchImpl(input, { ...init, signal: request.signal }).then(async (response) => {
        // The caller reads the body after the promise, so the promise waits for the whole body.
        await response.clone().arrayBuffer();
        resolve(response);
      }).catch(reject);
    }).finally(() => { ended.abort(); });
  };
}

/**
 * The `fetch` of an open of the Project or of a Chapter. A request with no answer in time goes one time more, with the larger
 * limit, because the Server can need more time after its restart. Each other failure is the one of the request.
 */
export function openFetch(fetchImpl: typeof fetch): typeof fetch {
  return async (input, init) => {
    let silent = false;
    try {
      return await limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => { silent = true; })(input, init);
    } catch (error) {
      if (!silent) throw error;
      return limitedFetch(fetchImpl, DECISION_RETRY_LIMIT_MS, () => {})(input, init);
    }
  };
}

/** True when a request ended by its limit. */
export const endedByLimit = (error: unknown): boolean => error instanceof DOMException && error.name === "TimeoutError";

/** A `fetch` that ends each request after `limitMs`. `onLimit` runs at each end by the limit. */
export function limitedFetch(fetchImpl: typeof fetch, limitMs: number, onLimit: () => void): typeof fetch {
  return async (input, init) => {
    const limit = new AbortController();
    const timer = setTimeout(() => {
      onLimit();
      limit.abort(new DOMException("The Server gave no answer in time", "TimeoutError"));
    }, limitMs);
    try {
      return await stoppedFetch(fetchImpl, limit.signal)(input, init);
    } finally {
      clearTimeout(timer);
    }
  };
}
