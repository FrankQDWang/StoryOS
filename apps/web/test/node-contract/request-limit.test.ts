import assert from "node:assert/strict";
import { test, vi } from "vitest";

import { DECISION_SEND_LIMIT_MS, limitedFetch, stoppedFetch } from "../../src/decision-request-limit.ts";

test.each(["the limit of the open", "the stop of the page"])("%s ends the request when the two are around it", async (from) => {
  vi.useFakeTimers();
  try {
    const page = new AbortController();
    let request: AbortSignal | null | undefined;
    const silent: typeof fetch = (_input, init) => {
      request = init?.signal;
      return new Promise<Response>(() => {});
    };
    const answer = limitedFetch(stoppedFetch(silent, page.signal), DECISION_SEND_LIMIT_MS, () => {})("/");
    const refused = assert.rejects(answer);
    assert.equal(request?.aborted, false);
    if (from === "the stop of the page") page.abort(new Error("The page ended"));
    else await vi.advanceTimersByTimeAsync(DECISION_SEND_LIMIT_MS);
    await refused;
    assert.equal(request?.aborted, true);
  } finally {
    vi.useRealTimers();
  }
});
