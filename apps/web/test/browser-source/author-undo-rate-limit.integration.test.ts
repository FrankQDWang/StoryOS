import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { AuthorUndoUnavailableError, AuthorUndoUnchangedError, createEditorSessionWritingController } from "../../src/editor-session-writing.ts";
import { ManuscriptEditor } from "../../src/manuscript-editor.tsx";
import type { EditorReadyState, PendingEditProjection } from "../../src/editor-types.ts";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd, manuscriptBody } from "../support/manuscript-surface.ts";
import { holdJournalStore, openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import {
  CHAPTER,
  PROJECT,
  SESSION,
  createBrowserScenario,
  jsonResponse,
  requestHeaders,
} from "./scenario.ts";

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { open, opened };
}

async function openUndoEditor() {
  const test = await openJournalAppendTestWorkspace();
  test.workspace.session.author_undo_frontier_sequence = "1";
  const scenario = createBrowserScenario();
  const firstRead = gate();
  const firstAnswer = gate();
  const undoResponse = gate();
  firstRead.open();
  firstAnswer.open();
  undoResponse.open();
  const firstAnswerRead = gate();
  const refusedUndos = new Set([1]);
  const lostUndos = new Set<number>();
  // The reads of the Editor Session, and the gates of the Undo requests, by their number.
  const lostReads = new Set<number>();
  const undoGates = new Map<number, ReturnType<typeof gate>>();
  const gates = { firstRead, firstAnswer, undoResponse };
  const responses: { undo: unknown } = { undo: { ...undoFixture, project: { ...undoFixture.project,
    open: { kind: "current_chapter", current_chapter_id: CHAPTER } } } };
  let sessionReads = 0;
  const undoKeys: string[] = [];
  const unexpected: string[] = [];
  const project = `/api/v1/projects/${PROJECT}`;
  const fetchImpl: typeof fetch = async (input, init) => {
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    // Author Edits after an abandoned Undo stay in flight; these tests observe only Undo.
    if (name === `POST ${project}/manuscript/author-edits`) return new Promise<Response>(() => {});
    if (name === `GET ${project}/editor-sessions/${SESSION}`) {
      sessionReads += 1;
      if (sessionReads === 1) await gates.firstRead.opened;
      if (lostReads.has(sessionReads)) throw new TypeError("Failed to fetch");
      return jsonResponse({ ...scenario.session, schema_id: "storyos.query.editor-session.response.v2",
        author_undo_frontier_sequence: "1" });
    }
    if (name === `POST ${project}/author-actions/undo`) {
      const attempt = undoKeys.push(requestHeaders(init).get("idempotency-key") ?? "");
      if (attempt === 1) await gates.firstAnswer.opened;
      await undoGates.get(attempt)?.opened;
      if (lostUndos.has(attempt)) throw new TypeError("Failed to fetch");
      if (!refusedUndos.has(attempt)) {
        await gates.undoResponse.opened;
        return jsonResponse(responses.undo);
      }
      const response = new Response(JSON.stringify({ schema_id: "storyos.problem.v1",
        code: "challenge_rate_limited", message: "The command challenge rate limit is exceeded." }),
      { status: 429, headers: { "content-type": "application/json", "retry-after": "7" } });
      const text = response.text.bind(response);
      response.text = async () => { const body = await text(); firstAnswerRead.open(); return body; };
      return response;
    }
    unexpected.push(name);
    throw new Error(`unexpected request: ${name}`);
  };
  const timers: Array<{ callback: () => void; timeout: number; cleared: boolean }> = [];
  const projections: PendingEditProjection[] = [];
  const failures: unknown[] = [];
  // The work of a test in the task of an answer that leaves the Chapter, and each end of an Undo that the editor gives.
  const leaves = { now: () => {} };
  const ends: (string | null | undefined)[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const open = (workspace: EditorReadyState) => {
    const controller = createEditorSessionWritingController({ workspace, baseUrl: location.origin, fetchImpl,
      onFailure: (error) => { failures.push(error); },
      onUndoLeaves: () => { leaves.now(); },
      setTimeoutImpl: (callback, timeout) => timers.push({ callback, timeout, cleared: false }) - 1,
      clearTimeoutImpl: (timer) => { if (typeof timer === "number" && timers[timer]) timers[timer].cleared = true; } });
    controller.subscribe(() => { projections.push(controller.snapshot().projection); });
    return controller;
  };
  let writing = open(test.workspace);
  const props: Parameters<typeof ManuscriptEditor>[0] = { blocks: test.workspace.openedProjection.blocks, editable: true,
    writing, onUndoCurrentChapter: (chapterId) => { ends.push(chapterId); } };
  await act(async () => { root.render(createElement(ManuscriptEditor, props)); });
  const surface = host.querySelector<HTMLElement>("[data-manuscript-editor]")!;
  surface.focus();
  let unmounted = false;
  return {
    lostReads, undoGates,
    /** Runs the one timer of the length `timeout` that waits. */
    async runTimer(timeout: number) {
      const waiting = () => timers.filter((timer) => timer.timeout === timeout && !timer.cleared);
      await expect.poll(() => waiting().length).toBe(1);
      const [timer] = waiting();
      timer!.cleared = true;
      timer!.callback();
    },
    leaves, ends, abandonUndo: () => { writing.abandonUndo(); },
    gates, responses, sessionReads: () => sessionReads, refusedUndos, lostUndos, surface, timers, projections, failures, undoKeys,
    pressUndo() { void writing.undo(); },
    controller: () => writing,
    holdJournal: () => holdJournalStore(test.workspace.database.name, "intents"),
    // A new Editor Session workspace closes the controller of the earlier one, and that abandons its Undo.
    async replaceWorkspace() {
      writing.close();
      writing = open({ ...test.workspace });
      await act(async () => { root.render(createElement(ManuscriptEditor, { ...props, writing })); });
    },
    // Composition input abandons an Undo and does not submit an Author Edit.
    async startComposition() {
      focusManuscriptEnd(surface, window);
      const offset = manuscriptBody(surface).length;
      await applyImeComposition({ text: "!", replacementStart: offset, replacementEnd: offset,
        selectionStart: 1, selectionEnd: 1 });
    },
    // Every continuation after the body of the first answer is read is a microtask.
    async releaseFirstAnswer() {
      await act(async () => { gates.firstAnswer.open(); await firstAnswerRead.opened; await drain(); });
    },
    waitForRetryTimer: () => expect.poll(() => timers.some((timer) => timer.timeout === 7_000)).toBe(true),
    retryTimers: () => timers.filter((timer) => timer.timeout === 7_000),
    // A write transaction completes after each read and each base install that started before it.
    journalSettled: () => new Promise<void>((resolve) => {
      const { database } = test.workspace;
      database.transaction([...database.objectStoreNames], "readwrite").oncomplete = () => resolve();
    }),
    unmount: async () => { unmounted = true; await act(async () => { root.unmount(); }); },
    // The workspace view closes the controller when its Editor Session ends.
    closeController: () => { writing.close(); },
    async close() {
      for (const { open } of Object.values(gates)) open();
      if (!unmounted) await act(async () => { root.unmount(); });
      writing.close();
      host.remove();
      await test.close();
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previousAct });
      expect(unexpected).toEqual([]);
    },
  };
}

// One macrotask lets every continuation of an abandoned Undo run.
const drain = () => new Promise((resolve) => { setTimeout(resolve, 0); });

it("keeps the editor editable and ignores another Undo while an Author Undo waits for a rate limit, then sends it again", async () => {
  const undo = await openUndoEditor();
  try {
    undo.gates.firstAnswer = gate();
    undo.pressUndo();
    await expect.poll(() => undo.undoKeys.length).toBe(1);
    undo.pressUndo();
    undo.gates.firstAnswer.open();
    await undo.waitForRetryTimer();
    undo.pressUndo();
    await drain();
    expect({ failures: undo.failures, editable: undo.surface.getAttribute("contenteditable"),
      saveState: undo.projections.at(-1)?.save_state, undoRequests: undo.undoKeys.length,
      retryTimers: undo.retryTimers().length })
      .toEqual({ failures: [], editable: "true", saveState: "saving", undoRequests: 1, retryTimers: 1 });

    await act(async () => { undo.retryTimers()[0]!.callback(); });
    await expect.poll(() => undo.projections.at(-1)?.save_state).toBe("saved");

    const [key] = undo.undoKeys;
    expect({ failures: undo.failures, undoKeys: undo.undoKeys, editable: undo.surface.getAttribute("contenteditable") })
      .toEqual({ failures: [], undoKeys: [key, key], editable: "true" });
  } finally {
    await undo.close();
  }
});

it("shows the saved state again when an Author Undo after a rate limit is unavailable", async () => {
  const undo = await openUndoEditor();
  try {
    undo.responses.undo = { ...undoFixture, effect: { kind: "unavailable", reason: "barrier" },
      receipt: { ...undoFixture.receipt, result: "refused", author_action_sequence: null,
        authoritative_commit_ids: [], authoritative_revision_ids: [] } };
    undo.pressUndo();
    await undo.waitForRetryTimer();
    await act(async () => { undo.retryTimers()[0]!.callback(); });
    await expect.poll(() => undo.failures.length).toBe(1);

    expect({ saveState: undo.projections.at(-1)?.save_state,
      failure: undo.failures[0] instanceof AuthorUndoUnavailableError ? undo.failures[0].reason : undo.failures[0],
      editable: undo.surface.getAttribute("contenteditable") })
      .toEqual({ saveState: "saved", failure: "barrier", editable: "true" });
  } finally {
    await undo.close();
  }
});

it.each(["input", "unmount", "close"] as const)("ends the rate limit wait of an Author Undo at the editor %s boundary", async (boundary) => {
  const undo = await openUndoEditor();
  try {
    undo.pressUndo();
    await undo.waitForRetryTimer();
    if (boundary === "input") await applyTrustedInput({ operation: "insert_text", text: "!" });
    else if (boundary === "unmount") await undo.unmount();
    else undo.closeController();
    await drain();

    expect({ cleared: undo.retryTimers()[0]!.cleared, undoRequests: undo.undoKeys.length, failures: undo.failures })
      .toEqual({ cleared: true, undoRequests: 1, failures: [] });
  } finally {
    await undo.close();
  }
});

// The text of the composition is not captured yet, so a message must not take the page for saved.
it("keeps 保存中 when a composition ends the rate limit wait of an Author Undo", async () => {
  const undo = await openUndoEditor();
  try {
    undo.pressUndo();
    await undo.waitForRetryTimer();
    const journal = await undo.holdJournal();
    await undo.startComposition();
    await drain();
    await journal.release();
    await undo.journalSettled();
    await drain();
    expect([undo.projections.at(-1)?.save_state, undo.undoKeys.length, undo.failures]).toEqual(["saving", 1, []]);
    await applyImeComposition({ operation: "cancel" });
  } finally {
    await undo.close();
  }
});

it("starts the pauses of a lost Author Undo again when the network comes back during a request, and for the read after it", async () => {
  const undo = await openUndoEditor();
  try {
    undo.refusedUndos.clear();
    for (const attempt of [1, 2, 3, 4]) undo.lostUndos.add(attempt);
    undo.lostReads.add(2);
    const third = gate();
    undo.undoGates.set(3, third);
    undo.pressUndo();
    for (const pause of [250, 500]) await undo.runTimer(pause);
    await expect.poll(() => undo.undoKeys.length).toBe(3);
    dispatchEvent(new Event("online"));
    third.open();
    for (const pause of [250, 500]) await undo.runTimer(pause);
    await expect.poll(() => undo.undoKeys.length).toBe(5);
    // The answer came, and the read after it is lost.
    await undo.runTimer(250);
    await expect.poll(() => undo.projections.at(-1)?.save_state).toBe("saved");
    expect([undo.undoKeys.length, new Set(undo.undoKeys).size, undo.failures]).toEqual([5, 1, []]);
  } finally {
    await undo.close();
  }
});

it.each(["a lost request", "a rate limit after a lost request"])("starts no pause after the close of the editor part at %s", async (end) => {
  const undo = await openUndoEditor();
  try {
    undo.refusedUndos.clear();
    undo.lostUndos.add(1);
    if (end === "a lost request") undo.lostUndos.add(2);
    else undo.refusedUndos.add(2);
    const second = gate();
    undo.undoGates.set(2, second);
    undo.pressUndo();
    await undo.runTimer(250);
    await expect.poll(() => undo.undoKeys.length).toBe(2);
    undo.closeController();
    second.open();
    await drain();
    await drain();
    expect([undo.timers.filter(({ cleared }) => !cleared), undo.undoKeys.length, undo.failures]).toEqual([[], 2, []]);
  } finally {
    await undo.close();
  }
});

it("keeps the run of the second Author Undo when the first one, which input ended, gets its read", async () => {
  const undo = await openUndoEditor();
  try {
    undo.refusedUndos.clear();
    undo.gates.firstRead = gate();
    undo.gates.undoResponse = gate();
    undo.pressUndo();
    await expect.poll(undo.sessionReads).toBe(1);
    undo.abandonUndo();
    undo.pressUndo();
    await expect.poll(() => undo.undoKeys.length).toBe(1);
    undo.gates.firstRead.open();
    await drain();
    await drain();
    let idle = false;
    void undo.controller().whenIdle().then(() => { idle = true; });
    await drain();
    expect([idle, undo.controller().undoInProgress()]).toEqual([false, true]);
    undo.gates.undoResponse.open();
    await expect.poll(() => [idle, undo.controller().undoInProgress()]).toEqual([true, false]);
  } finally {
    await undo.close();
  }
});

it("keeps the stop of a composition whose text the page cannot take", async () => {
  const undo = await openUndoEditor();
  try {
    const controller = undo.controller();
    controller.setComposing(true);
    controller.showSaving();
    controller.setComposing(false);
    controller.fail(new Error("Manuscript replacement is not a supported Block edit"));
    await drain();
    await undo.journalSettled();
    await drain();
    expect([controller.snapshot().local, undo.failures.length]).toEqual([true, 1]);
  } finally {
    await undo.close();
  }
});

it.each(["input", "close"] as const)("sends a lost Author Undo again after a rate limit, but not after the close of its editor part: %s", async (boundary) => {
  const undo = await openUndoEditor();
  try {
    undo.lostUndos.add(1).add(2);
    undo.refusedUndos.clear();
    undo.refusedUndos.add(3);
    undo.pressUndo();
    for (const pause of [250, 500]) await undo.runTimer(pause);
    await undo.waitForRetryTimer();
    if (boundary === "input") {
      await undo.startComposition();
      await undo.runTimer(7_000);
    } else {
      undo.closeController();
      expect(undo.timers.filter((timer) => timer.timeout === 7_000 && !timer.cleared)).toEqual([]);
    }
    await expect.poll(() => undo.undoKeys.length).toBe(boundary === "input" ? 4 : 3);
    await drain();
    expect([new Set(undo.undoKeys).size, undo.failures]).toEqual([1, []]);
    if (boundary === "input") await applyImeComposition({ operation: "cancel" });
  } finally {
    await undo.close();
  }
});

it("keeps new input when the author types while the second Author Undo request is in flight", async () => {
  const undo = await openUndoEditor();
  try {
    undo.gates.undoResponse = gate();
    undo.pressUndo();
    await undo.waitForRetryTimer();
    await act(async () => { undo.retryTimers()[0]!.callback(); });
    await expect.poll(() => undo.undoKeys.length).toBe(2);
    focusManuscriptEnd(undo.surface, window);
    await applyTrustedInput({ operation: "insert_text", text: "!" });
    await act(async () => {
      undo.gates.undoResponse.open();
      await drain();
      await undo.journalSettled();
      await drain();
    });

    // The page reads the Editor Session only before the Undo: it does not use a read for an Undo that input ended.
    expect({ text: undo.surface.textContent, failures: undo.failures, reads: undo.sessionReads() })
      .toEqual({ text: "Base!", failures: [], reads: 1 });
  } finally {
    await undo.close();
  }
});

it("does not send an abandoned Author Undo when its first read completes after new input", async () => {
  const undo = await openUndoEditor();
  try {
    undo.gates.firstRead = gate();
    undo.pressUndo();
    await undo.startComposition();
    await act(async () => { undo.gates.firstRead.open(); await drain(); await drain(); });

    expect({ undoRequests: undo.undoKeys.length, failures: undo.failures })
      .toEqual({ undoRequests: 0, failures: [] });
    await applyImeComposition({ operation: "cancel" });
  } finally {
    await undo.close();
  }
});

it("starts no Retry-After wait for an abandoned Author Undo and accepts the next Ctrl/Cmd+Z at once", async () => {
  const undo = await openUndoEditor();
  try {
    undo.gates.firstAnswer = gate();
    undo.pressUndo();
    await expect.poll(() => undo.undoKeys.length).toBe(1);
    await undo.replaceWorkspace();
    await undo.releaseFirstAnswer();

    expect({ retryTimers: undo.retryTimers().length, failures: undo.failures,
      saving: undo.projections.filter((projection) => projection.save_state === "saving").length })
      .toEqual({ retryTimers: 0, failures: [], saving: 0 });
    undo.pressUndo();
    await expect.poll(() => undo.undoKeys.length).toBe(2);
  } finally {
    await undo.close();
  }
});

it("says that an Author Undo changed nothing when its rate limit comes after new input", async () => {
  const undo = await openUndoEditor();
  try {
    undo.gates.firstAnswer = gate();
    undo.pressUndo();
    await expect.poll(() => undo.undoKeys.length).toBe(1);
    undo.abandonUndo();
    await undo.releaseFirstAnswer();
    expect([undo.failures.map((error) => error instanceof AuthorUndoUnchangedError), undo.retryTimers()]).toEqual([[true], []]);
  } finally {
    await undo.close();
  }
});

// The caller stops the input at the answer, so it needs the end of each Undo, also of an abandoned one.
it("gives the end of an Undo that is abandoned after its answer left the Chapter", async () => {
  const undo = await openUndoEditor();
  try {
    undo.refusedUndos.clear();
    // The Undo of a command of the tree has a commit and no Revision.
    const { authoritative_revision: _none, ...effect } = undoFixture.effect;
    undo.responses.undo = { ...undoFixture, effect };
    undo.leaves.now = undo.abandonUndo;
    focusManuscriptEnd(undo.surface, window);
    await applyTrustedInput({ operation: "undo_latest_author_action" });
    await expect.poll(() => undo.ends).toEqual([undefined]);
    expect(undo.failures).toEqual([]);
  } finally {
    await undo.close();
  }
});
