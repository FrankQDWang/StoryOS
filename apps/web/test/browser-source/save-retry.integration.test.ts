import { expect, it } from "vitest";

import type { InputOrigin } from "../../src/editor-types.ts";
import type { InputMark } from "../../src/chapter-edit-history.ts";
import { readJournalSnapshot } from "../../src/local-edit-journal.ts";
import "../support/short-poll.ts";
import { T0, openWaitEditor, typed } from "./wait-editor.ts";

// Issue 2579: the tries of a save that gets no answer, and the saves of the input that waits behind it.

/** An editor whose Challenge gets no answer while `lost` is true. Each input comes one second after the one before. */
async function openLostEditor() {
  const network = { lost: true };
  const editor = await openWaitEditor({ firstResult: "applied", rateLimit: false, noAnswer: () => network.lost,
    times: Array.from({ length: 400 }, (_, index) => T0 + index * 1_000) });
  let body = "Base";
  const live = () => editor.timers.filter((timer) => !timer.cleared);
  return { ...editor, network, live, body: () => body,
    type(text: string, origin: InputOrigin = "typing", mark?: InputMark) {
      editor.writing.capture(typed(body, text), origin, undefined, mark);
      body = `${body}${text}`;
    },
    /** Takes the last letter back with ⌘Z. */
    undo() {
      const resultingBody = body.slice(0, -1);
      editor.writing.capture({ from: resultingBody.length, to: body.length, text: "", resultingBody, inputOrigin: "deletion" },
        "deletion", undefined, { move: "undo" });
      body = resultingBody;
    },
    /** Runs the one timer that waits, and gives its pause. */
    async next() {
      await editor.writing.whenIdle();
      expect(live().length).toBe(1);
      const timer = live()[0]!;
      timer.cleared = true;
      timer.callback();
      await editor.writing.whenIdle();
      return timer.timeout;
    } };
}
type LostEditor = Awaited<ReturnType<typeof openLostEditor>>;
const pauses = async (editor: LostEditor, count: number) => {
  const all: number[] = [];
  while (all.length < count) all.push(await editor.next());
  return all;
};
/** With the network, saves all input, and gives the count of the inputs in each save. */
async function saves(editor: LostEditor) {
  editor.network.lost = false;
  await expect.poll(async () => {
    await editor.next();
    return editor.writing.snapshot().projection.save_state;
  }, { timeout: 20_000 }).toBe("saved");
  expect([editor.failures, editor.writing.snapshot().projection.body]).toEqual([[], editor.body()]);
  return editor.authorEdits.map((edit) => edit.units);
}

it("waits longer after each try that gets no answer, and starts again at the short pause after a save and at the event online", async () => {
  const editor = await openLostEditor();
  try {
    editor.type("a");
    // The first pause is that of the input. Then come the pauses between two tries.
    expect(await pauses(editor, 9)).toEqual([250, 250, 500, 1_000, 2_000, 4_000, 5_000, 5_000, 5_000]);
    // Input does not move the next try, and it does not start one more.
    const before = [editor.live(), editor.challengeKeys.length];
    editor.type("b");
    editor.type("c", "composition_confirmation");
    await editor.writing.whenIdle();
    expect([editor.live(), editor.challengeKeys.length]).toEqual(before);

    window.dispatchEvent(new Event("online"));
    await editor.writing.whenIdle();
    expect(editor.challengeKeys.length).toBe(10);
    expect(await pauses(editor, 2)).toEqual([250, 500]);
    expect(new Set(editor.challengeKeys).size).toBe(1);

    expect(await saves(editor)).toEqual([1, 2]);
    editor.network.lost = true;
    editor.type("d");
    expect(await pauses(editor, 3)).toEqual([250, 250, 500]);
  } finally {
    await editor.close();
  }
});

it("sends nothing at the event online when no save waits, and after the close of the editor", async () => {
  const editor = await openLostEditor();
  try {
    window.dispatchEvent(new Event("online"));
    editor.type("a");
    await editor.writing.whenIdle();
    window.dispatchEvent(new Event("online"));
    await editor.writing.whenIdle();
    expect(editor.challengeKeys.length).toBe(0);
    await editor.next();
    editor.writing.close();
    window.dispatchEvent(new Event("online"));
    await editor.writing.whenIdle();
    expect(editor.challengeKeys.length).toBe(1);
  } finally {
    await editor.close();
  }
});

it("tries again while the author writes with an input method, which composes most of the time", async () => {
  const editor = await openLostEditor();
  try {
    editor.type("a");
    expect(await pauses(editor, 3)).toEqual([250, 250, 500]);
    const waiting = editor.live();
    editor.writing.setComposing(true);
    expect(editor.live()).toEqual(waiting);
    expect(await pauses(editor, 1)).toEqual([1_000]);
    expect(editor.challengeKeys.length).toBe(4);
    const next = editor.live();
    editor.type("字", "composition_confirmation");
    editor.writing.setComposing(false);
    editor.writing.setComposing(true);
    await editor.writing.whenIdle();
    expect(editor.live()).toEqual(next);
    // The save that waited settles during the composition. The input after it goes after the composition.
    editor.network.lost = false;
    await editor.next();
    expect([editor.authorEdits.length, editor.live()]).toEqual([1, []]);
    editor.writing.setComposing(false);
    expect(await saves(editor)).toEqual([1, 1]);
  } finally {
    await editor.close();
  }
});

it("saves 300 compositions that waited as two saves of at most 240 inputs", async () => {
  const editor = await openLostEditor();
  try {
    editor.type("a");
    await editor.next();
    for (let index = 0; index < 300; index += 1) {
      editor.type("字", "composition_confirmation");
      // The author types no faster than the Journal writes.
      if (index % 100 === 99) await editor.writing.whenIdle();
    }
    await editor.writing.whenIdle();
    expect([editor.writing.snapshot().projection.save_state, editor.failures,
      (await readJournalSnapshot(editor.workspace)).records.length]).toEqual(["saving", [], 301]);
    expect(await saves(editor)).toEqual([1, 240, 60]);
  } finally {
    await editor.close();
  }
}, 90_000);

const ORDERS: Record<string, readonly [(editor: LostEditor) => void, number[]]> = {
  "letters with a pause": [(editor) => { editor.type("b"); editor.type("c"); }, [1, 2]],
  "a paste between letters": [(editor) => { editor.type("b"); editor.type("cd", "paste"); editor.type("e"); }, [1, 3]],
  "a step of ⌘Z between letters": [(editor) => { editor.type("b"); editor.undo(); editor.type("c"); }, [1, 1, 1, 1]],
};
it.each(Object.keys(ORDERS))("gives each save its inputs for %s that waited", async (name) => {
  const editor = await openLostEditor();
  try {
    const [act, units] = ORDERS[name]!;
    editor.type("a");
    await editor.next();
    act(editor);
    expect(await saves(editor)).toEqual(units);
  } finally {
    await editor.close();
  }
});
