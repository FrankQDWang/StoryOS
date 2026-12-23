/**
 * The longest time of one request that the page sends by itself for a decision: a Command Challenge or a command, from
 * its start to the end of its answer. Then the decision has no known result, and its retry shows (#2562).
 */
export const DECISION_SEND_LIMIT_MS = 10_000;
/**
 * The longest time of one request of a retry that the author presses. It is larger, because the Server can drop the
 * work of a stopped request before its commit: when each answer takes longer than the limit above, this retry still ends
 * the decision (#2562).
 */
export const DECISION_RETRY_LIMIT_MS = 60_000;

/** A `fetch` that `signal` stops: its request ends, also while its body arrives, and its promise is refused. */
export function stoppedFetch(fetchImpl: typeof fetch, signal: AbortSignal): typeof fetch {
  return (input, init) => new Promise<Response>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener("abort", () => { reject(signal.reason); }, { once: true });
    fetchImpl(input, { ...init, signal }).then(async (response) => {
      // The caller reads the body after the promise, so the promise waits for the whole body.
      await response.clone().arrayBuffer();
      resolve(response);
    }).catch(reject);
  });
}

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
