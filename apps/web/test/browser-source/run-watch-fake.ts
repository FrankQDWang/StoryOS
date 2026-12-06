/** One Run Watch response that the test holds open. */
export interface HeldWatch {
  /** True after the page aborted the request or cancelled the body. */
  readonly closed: boolean;
  /** True after `end`. */
  readonly ended: boolean;
  /** True when the page took from the response each part that the test sent, or closed the response. */
  readonly read: boolean;
  /**
   * Sends each run as one event, after a comment line with a send time, as the Server does (ADR 0112 section 5). The
   * events go in one part of the response.
   */
  send(...runs: object[]): void;
  /** Sends a comment line only: a part of the response with no event. */
  comment(): void;
  /** Ends the response, as the Server does after the event of a Run that works no more. */
  end(): void;
  /** Ends the response with a failure, as a lost connection does. */
  fail(): void;
}

/**
 * A fake of the Run Watch route. `answer(init)` gives a `text/event-stream` response that stays open until the test
 * ends it, the page aborts the request, or the page cancels the body. `watches` has each response in the order of the
 * opens. The fake serves no other request: the fake Server of a test calls `answer` only for its exact Run Watch path.
 */
export function runWatchFake() {
  const encoder = new TextEncoder();
  const watches: HeldWatch[] = [];
  return {
    watches,
    /** The newest Run Watch. */
    get last(): HeldWatch {
      const watch = watches.at(-1);
      if (watch === undefined) throw new Error("No Run Watch is open");
      return watch;
    },
    /** The number of the Run Watches that are not closed and not ended. */
    get open(): number {
      return watches.filter((watch) => !watch.closed && !watch.ended).length;
    },
    answer(init: RequestInit | undefined): Response {
      let stream!: ReadableStreamDefaultController<Uint8Array>;
      const state = { closed: false, ended: false };
      const watch: HeldWatch = {
        get closed() { return state.closed; },
        get ended() { return state.ended; },
        get read() { return state.closed || stream.desiredSize === 1; },
        send(...runs) {
          const time = `: ${new Date().toISOString()}\n`;
          stream.enqueue(encoder.encode(runs.map((run) => `${time}data: ${JSON.stringify(run)}\n\n`).join("")));
        },
        comment() {
          stream.enqueue(encoder.encode(`: ${new Date().toISOString()}\n`));
        },
        end() {
          state.ended = true;
          stream.close();
        },
        fail() {
          state.ended = true;
          stream.error(new TypeError("network error"));
        },
      };
      const body = new ReadableStream<Uint8Array>({
        start(controller) { stream = controller; },
        cancel() { state.closed = true; },
      });
      init?.signal?.addEventListener("abort", () => {
        state.closed = true;
        if (!state.ended) stream.error(init.signal?.reason);
      });
      watches.push(watch);
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    },
  };
}
