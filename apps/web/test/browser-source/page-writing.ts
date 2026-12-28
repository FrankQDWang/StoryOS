import { createAuthorQueue } from "../../src/author-queue.ts";
import type { PageTimers } from "../../src/page-timers.ts";
import { openEditorWorkspace } from "../../src/editor-session.ts";
import { createEditorSessionWritingController } from "../../src/editor-session-writing.ts";
import { pageTexts } from "../../src/unsaved-texts.ts";
import { given } from "./page-end.ts";

/** Opens a workspace whose owner of the texts has the requests and the timers of a later `pageWriting`. */
export function openPageWorkspace(options: Parameters<typeof openEditorWorkspace>[0]) {
  const first = options.fetchImpl!;
  pageTexts.timers = {
    setTimeoutImpl: (callback, timeout) => (given.now.setTimeoutImpl ?? ((run, ms) => setTimeout(run, ms)))(callback, timeout),
    clearTimeoutImpl: (timer) => { (given.now.clearTimeoutImpl ?? clearTimeout)(timer as number); },
  };
  return openEditorWorkspace({ ...options, fetchImpl: (input, init) => (given.now.fetchImpl ?? first)(input, init) });
}

/** The writing controller of the page. In the app it and the owner of the texts have the same requests and timers. */
export function pageWriting(options: Omit<Parameters<typeof createEditorSessionWritingController>[0], "authorQueue"> & PageTimers) {
  const { setTimeoutImpl: _start, clearTimeoutImpl: _stop, ...page } = given.now = options;
  const noTree = () => { throw new Error("This page has no command of the tree"); };
  return createEditorSessionWritingController({ ...page,
    authorQueue: createAuthorQueue({ started: () => 0, read: noTree, send: noTree, newKey: () => crypto.randomUUID() }) });
}
