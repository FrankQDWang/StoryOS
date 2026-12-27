import { afterAll, expect, it } from "vitest";
import "../support/short-poll.ts";

import { FIRST_APPEND_EDIT } from "./local-edit-journal-append-fixture.ts";
import { ACTIVE_SESSION_KEY, CANDIDATE_REVISION, PROPOSAL, candidateTyped, openWaitEditor, typed } from "./wait-editor.ts";

const CANDIDATE = { proposalId: PROPOSAL, revisionId: CANDIDATE_REVISION };

afterAll(() => {
  expect(localStorage.getItem(ACTIVE_SESSION_KEY)).toBeNull();
});

it("resolves a flush only after each run that followed a held request is saved", async () => {
  let release!: () => void;
  const authorEditGate = new Promise<void>((resolve) => { release = resolve; });
  const editor = await openWaitEditor({ authorEditGate });
  try {
    editor.writing.capture(FIRST_APPEND_EDIT, "typing");
    void editor.writing.flush();
    await expect.poll(() => editor.authorEdits.length).toBe(1);
    editor.writing.capture(typed("Base!", "乙"), "composition_confirmation");
    editor.writing.capture(typed("Base!乙", "丙"), "composition_confirmation");
    const flushed = editor.writing.flush();
    release();
    await flushed;
    await expect.poll(() => ({ failures: editor.failures, projection: editor.writing.snapshot().projection }))
      .toEqual({ failures: [],
        projection: expect.objectContaining({ body: "Base!乙丙", save_state: "saved", unsettled_intent_count: 0 }) });
  } finally {
    await editor.close();
  }
});

// Issue 2561: a candidate takes its first input only on the saved text of the Chapter.
it("accepts the first input in a candidate only while no text of the Chapter waits, also after a reload", async () => {
  const release: (() => void)[] = [];
  const [authorEditGate, secondAuthorEditGate] = [0, 1].map(() =>
    new Promise<void>((resolve) => { release.push(resolve); })) as [Promise<void>, Promise<void>];
  const editor = await openWaitEditor({ authorEditGate, secondAuthorEditGate });
  /** Whether text of the Chapter waits, and whether a candidate takes input. */
  let { writing } = editor;
  const gate = () => [writing.chapterTextWaits(), writing.canAcceptInput(CANDIDATE)];
  try {
    const gates: Record<string, boolean[]> = { opened: gate() };
    writing.capture(FIRST_APPEND_EDIT, "typing");
    gates.captured = gate();
    await expect.poll(() => editor.workspace.texts.snapshot().onlyOnPage).toBe(false);
    gates.stored = gate();
    writing = editor.controller(await editor.open());
    gates.reloaded = gate();
    void writing.flush();
    await expect.poll(() => editor.authorEdits.length).toBe(1);
    gates.sent = gate();
    release[0]!();
    await expect.poll(() => writing.snapshot().projection.save_state).toBe("saved");
    gates.saved = gate();
    writing.capture(candidateTyped("Candidate", "!"), "typing");
    gates.candidate = gate();
    await expect.poll(() => editor.workspace.texts.snapshot().onlyOnPage).toBe(false);
    writing.capture(typed("Base!", "?"), "typing");
    gates.after = gate();
    void writing.flush();
    await expect.poll(() => editor.authorEdits.length).toBe(2);
    gates.candidateSent = gate();
    const none = [true, false];
    expect(gates).toEqual({ opened: [false, true], captured: none, stored: none, reloaded: none, sent: none,
      saved: [false, true], candidate: [false, true], after: none, candidateSent: none });
  } finally {
    for (const end of release) end();
    writing.close();
    await editor.close();
  }
});
