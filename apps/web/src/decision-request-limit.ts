/**
 * The longest time of one request that the page sends by itself for a decision: a Command Challenge or a command, from
 * its start to the end of its answer. Then the decision has no known result, and its retry shows (#2562).
 */
export const DECISION_SEND_LIMIT_MS = 10_000;
/**
 * The longest time of the requests of a retry that the author presses. It is larger, because the Server drops the work
 * of a stopped request: when each answer takes longer than the limit above, this retry still ends the decision (#2562).
 */
export const DECISION_RETRY_LIMIT_MS = 60_000;

/** The errors of the requests that a limit ended. The flow reads no field and no class of the error of a send. */
const limitErrors = new WeakSet<object>();

/** A `fetch` that ends each request after `limitMs`, also while its body arrives. The page then gets no late answer. */
export function limitedFetch(fetchImpl: typeof fetch, limitMs: number): typeof fetch {
  return (input, init) => new Promise<Response>((resolve, reject) => {
    const limit = new AbortController();
    setTimeout(() => {
      const reason = new DOMException("The Server gave no answer in time", "TimeoutError");
      limitErrors.add(reason);
      limit.abort(reason);
      reject(reason);
    }, limitMs);
    fetchImpl(input, { ...init, signal: limit.signal }).then(resolve, reject);
  });
}

/** True for the error of a request that its limit ended. */
export const endedByLimit = (error: unknown): boolean => limitErrors.has(error as object);
