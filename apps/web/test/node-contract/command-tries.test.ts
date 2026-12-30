import { expect, it } from "vitest";

import { untilAnswered } from "../../src/command-tries.ts";

/** A signal that counts its listeners. */
function counted() {
  const { signal } = new AbortController();
  const count = { now: 0, most: 0 };
  const add = signal.addEventListener.bind(signal);
  signal.addEventListener = (type: string, listener: EventListener, options?: AddEventListenerOptions) => {
    count.now += 1;
    count.most = Math.max(count.most, count.now);
    add(type, listener, options);
  };
  // The end of the signal of a listener comes here too.
  const remove = signal.removeEventListener.bind(signal);
  signal.removeEventListener = (type: string, listener: EventListener) => {
    count.now -= 1;
    remove(type, listener);
  };
  return { signal, count };
}

it("leaves no listener on the signals of a command after 50 tries", async () => {
  const [tries, request] = [counted(), counted()];
  let copies = 0;
  const end = await untilAnswered(async (fetchImpl) => {
    await fetchImpl("http://storyos.test");
    copies += 1;
    if (copies < 50) throw new TypeError("Failed to fetch");
    return copies;
  }, { fetchImpl: async () => new Response(""), signal: tries.signal, request: request.signal,
    network: new EventTarget(), timers: { setTimeoutImpl: (callback) => { queueMicrotask(callback); return 0; },
      clearTimeoutImpl: () => {} } });

  expect({ end, tries: tries.count, request: request.count }).toEqual({ end: { answer: 50 },
    tries: { now: 0, most: 1 }, request: { now: 0, most: 1 } });
});
