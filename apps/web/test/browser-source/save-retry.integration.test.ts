import { expect, it, onTestFinished } from "vitest";

import type { InputOrigin } from "../../src/editor-types.ts";
import type { InputMark } from "../../src/chapter-edit-history.ts";
import "../support/short-poll.ts";
import { OPERATION, PROPOSAL, T0, candidateTyped, openWaitEditor, typed } from "./wait-editor.ts";

// Issue 2579: the tries of a save that gets no answer, and the saves of the input that waits behind it.

/**
 * An editor whose save and whose read of its outcome get no answer while `lost` is true. The author waits one second
 * before each input, or the time of `after`. The input goes into the Chapter, or into a candidate.
 */
async function openLostEditor(candidate = false) {
  const network = { lost: true };
  let time = T0;
  let pause = 1_000;
  const editor = await openWaitEditor({ noAnswer: () => network.lost, times: [], now: () => time });
  onTestFinished(() => editor.close());
  let body = candidate ? "Candidate" : "Base";
  const live = () => editor.timers.filter((timer) => !timer.cleared);
  return { ...editor, network, live, body: () => body,
    /** The requests of the tries: a send of the save, or a read of its outcome. */
    tries: () => editor.sends.length + editor.reads.length,
    /** The text that the controller shows. */
    shown: () => candidate ? editor.writing.snapshot().candidates.get(`${PROPOSAL}:${OPERATION}`)?.text
      : editor.writing.snapshot().projection.body,
    /** The time that the author waits before the next inputs. */
    after(milliseconds: number) { pause = milliseconds; },
    type(text: string, origin: InputOrigin = "typing", mark?: InputMark) {
      time += pause;
      editor.writing.capture(candidate ? candidateTyped(body, text) : typed(body, text), origin, undefined, mark);
      body = `${body}${text}`;
    },
    /** Takes the last letter back with ⌘Z. */
    undo() {
      const resultingBody = body.slice(0, -1);
      time += pause;
      const edit = { from: resultingBody.length, to: body.length, text: "", resultingBody, inputOrigin: "deletion" as const };
      editor.writing.capture(candidate ? { ...candidateTyped(body, ""), ...edit } : edit, "deletion", undefined, { move: "undo" });
      body = resultingBody;
    },
    /** Runs the one timer that waits, and gives its pause. */
    async next() {
      await editor.writing.whenIdle();
      const [timer, ...others] = live();
      expect(others).toEqual([]);
      if (timer === undefined) throw new Error("no timer waits");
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
  expect([editor.failures, editor.shown()]).toEqual([[], editor.body()]);
  return editor.authorEdits.map((edit) => edit.units);
}

it("waits longer after each try that gets no answer, and starts again at the short pause after a save and at the event online", async () => {
  const editor = await openLostEditor();
  editor.type("a");
  // The first pause is that of the input. Then come the pauses between two tries.
  expect(await pauses(editor, 9)).toEqual([250, 250, 500, 1_000, 2_000, 4_000, 5_000, 5_000, 5_000]);
  // Input does not move the next try, and it does not start one more.
  const tries = editor.tries();
  const before = [editor.live(), tries];
  editor.type("b");
  editor.type("c", "composition_confirmation");
  await editor.writing.whenIdle();
  expect([editor.live(), editor.tries()]).toEqual(before);

  window.dispatchEvent(new Event("online"));
  await editor.writing.whenIdle();
  expect(editor.tries()).toBeGreaterThan(tries);
  expect(await pauses(editor, 2)).toEqual([250, 500]);
  // Each try has the key of the save.
  expect(new Set([...editor.sends, ...editor.reads]).size).toBe(1);

  expect(await saves(editor)).toEqual([1, 2]);
  editor.network.lost = true;
  editor.type("d");
  expect(await pauses(editor, 3)).toEqual([250, 250, 500]);
});

it("sends nothing at the event online when no save waits, and after the close of the editor", async () => {
  const editor = await openLostEditor();
  window.dispatchEvent(new Event("online"));
  editor.type("a");
  await editor.writing.whenIdle();
  window.dispatchEvent(new Event("online"));
  await editor.writing.whenIdle();
  expect(editor.sends.length).toBe(0);
  await editor.next();
  editor.writing.close();
  window.dispatchEvent(new Event("online"));
  await editor.writing.whenIdle();
  expect(editor.sends.length).toBe(1);
});

it("tries again while the author writes with an input method, which composes most of the time", async () => {
  const editor = await openLostEditor();
  editor.type("a");
  expect(await pauses(editor, 3)).toEqual([250, 250, 500]);
  const waiting = editor.live();
  const tries = editor.tries();
  editor.writing.setComposing(true);
  expect(editor.live()).toEqual(waiting);
  expect(await pauses(editor, 1)).toEqual([1_000]);
  expect(editor.tries()).toBeGreaterThan(tries);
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
});

it("saves 300 compositions that waited as two saves of at most 240 inputs", async () => {
  const editor = await openLostEditor();
  editor.type("a");
  await editor.next();
  for (let index = 0; index < 300; index += 1) {
    editor.type("字", "composition_confirmation");
    // The author types no faster than the Journal writes.
    if (index % 100 === 99) await editor.writing.whenIdle();
  }
  await editor.writing.whenIdle();
  expect([editor.writing.snapshot().projection.save_state, editor.failures]).toEqual(["saving", []]);
  expect(await saves(editor)).toEqual([1, 240, 60]);
}, 90_000);

/** The inputs after the first save got no answer. The end is the count of the inputs in each save. */
const ORDERS: Record<string, readonly [(editor: LostEditor) => Promise<void> | void, number[]]> = {
  "letters with a pause": [(editor) => { editor.type("b"); editor.type("c"); }, [1, 2]],
  "a paste between letters": [(editor) => { editor.type("b"); editor.type("cd", "paste"); editor.type("e"); }, [1, 3]],
  "a step of ⌘Z between letters": [(editor) => { editor.type("b"); editor.undo(); editor.type("c"); }, [1, 1, 1, 1]],
  "a step of ⌘Z at once after a paste": [(editor) => {
    editor.type("b");
    editor.after(0);
    editor.type("cd", "paste");
    editor.undo();
  }, [1, 2, 1]],
  "a step of ⌘Z, a letter at once, and a letter after a pause": [(editor) => {
    editor.type("b");
    editor.undo();
    editor.after(100);
    editor.type("c");
    editor.after(1_000);
    editor.type("d");
  }, [1, 1, 2, 1]],
  "a step of ⌘Z after a pause when a save of 300 letters started": [async (editor) => {
    editor.after(0);
    for (let index = 0; index < 300; index += 1) {
      editor.type("b");
      if (index % 100 === 99) await editor.writing.whenIdle();
    }
    editor.after(1_000);
    editor.network.lost = false;
    await editor.next();
    expect([editor.authorEdits.length, editor.live().map((timer) => timer.timeout)]).toEqual([1, [250]]);
    editor.undo();
  }, [1, 240, 60, 1]],
  "a step of ⌘Z and a composition with a pause in it, after the first save": [async (editor) => {
    editor.type("b");
    editor.undo();
    editor.network.lost = false;
    await editor.next();
    editor.writing.setComposing(true);
    editor.type("字", "composition_confirmation");
    await editor.writing.whenIdle();
    editor.writing.setComposing(false);
  }, [1, 1, 1, 1]],
};
it.each(Object.keys(ORDERS).flatMap((name) => ["the Chapter", "a candidate"].map((place) => [name, place] as const)))(
  "gives each save its inputs for %s in %s", async (name, place) => {
  const editor = await openLostEditor(place === "a candidate");
  const [act, units] = ORDERS[name]!;
  editor.type("a");
  await editor.next();
  await act(editor);
  expect(await saves(editor)).toEqual(units);
}, 60_000);

// A save that changes the text moves the base, so the Journal itself starts a new run after it. A save with no change does not.
it.each(Object.keys(ORDERS).filter((name) => name.includes("save")))("gives each save its inputs after a save with no change for %s", async (name) => {
  const editor = await openLostEditor();
  const [act, units] = ORDERS[name]!;
  editor.type("");
  await editor.next();
  await act(editor);
  expect(await saves(editor)).toEqual(units);
}, 60_000);

it("tells from the first try with no answer to the answer that the save waits, also while a try runs or ends", async () => {
  const editor = await openLostEditor();
  editor.type("a");
  await editor.next();
  const waits = [editor.writing.waitsForAnswer()];
  const end = editor.writing.subscribe(() => { waits.push(editor.writing.waitsForAnswer()); });
  await pauses(editor, 2);
  end();
  expect([waits.length > 2, new Set(waits)]).toEqual([true, new Set([true])]);
  await saves(editor);
  expect(editor.writing.waitsForAnswer()).toBe(false);
});

it("tries one time at once when an action of the author needs the saved text, and answers that the input is not saved", async () => {
  const editor = await openLostEditor();
  editor.type("a");
  expect(await pauses(editor, 3)).toEqual([250, 250, 500]);
  const before = editor.tries();
  editor.type("b");
  expect(await editor.writing.runAfterQuiesce("settled", async () => {})).toEqual({ kind: "refused", reason: "unsettled_input" });
  expect([editor.live().map((timer) => timer.timeout), editor.tries()]).toEqual([[2_000], before + 1]);
});

it("sends nothing more after the browser took no write", async () => {
  const editor = await openLostEditor();
  editor.type("a");
  await editor.next();
  const tries = editor.tries();
  editor.writing.fail(new Error("The browser takes no write"));
  editor.network.lost = false;
  window.dispatchEvent(new Event("online"));
  await editor.writing.whenIdle();
  expect([editor.live(), editor.tries(), editor.authorEdits]).toEqual([[], tries, []]);
});
