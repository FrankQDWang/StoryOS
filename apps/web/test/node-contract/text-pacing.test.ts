import { describe, expect, it } from "vitest";

import { arrive as arriveAt, expectText, frame, type Pacing, shownAtOnce } from "../../src/text-pacing.ts";

// An arrival with no character that waits for a later character.
const arrive = (pacing: Pacing, text: string, ended: boolean, reduced: boolean, now = 0) =>
  arriveAt(pacing, text, text.length, ended, reduced, now);

// A controlled clock: one frame each 1/60 s.
const FRAME = 1000 / 60;

/** The released lengths after each frame of `frames`, from `start` at the time `at`. */
function play(start: Pacing, at: number, frames: number) {
  const lengths: number[] = [];
  let pacing = start;
  for (let step = 1; step <= frames; step++) {
    pacing = frame(pacing, at + step * FRAME, FRAME);
    lengths.push(pacing.released);
  }
  return { pacing, lengths };
}

const added = (lengths: readonly number[], from = 0) => lengths.map((length, at) => length - (at === 0 ? from : lengths[at - 1]!));

describe("the pacing of a text that grows", () => {
  it("releases no more than 300 characters each second and no more than 5 in one frame", () => {
    const { lengths } = play(arrive(expectText(), "字".repeat(390), false, false), 0, 60);

    expect(lengths.at(-1)).toBeLessThanOrEqual(300);
    expect(Math.max(...added(lengths))).toBeLessThanOrEqual(5);
  });

  it("releases at least 10 characters each second while characters wait", () => {
    const { lengths } = play(arrive(expectText(), "一二", false, false), 0, 12);

    // The first character shows in 100 ms, and the second in 200 ms.
    expect(lengths[5]).toBeGreaterThanOrEqual(1);
    expect(lengths[11]).toBe(2);
  });

  it("keeps new text in most frames when 20 characters come each 500 ms", () => {
    const text = "这一章的节奏问题主要在中段，冲突来得太晚。".repeat(10);
    let pacing = expectText();
    const lengths: number[] = [];
    for (let at = 0; at < 4000; at += FRAME) {
      // The model writes 40 characters each second, and the page reads its text each 500 ms.
      if (Math.floor(at / 500) !== Math.floor((at - FRAME) / 500) && at > 0) {
        pacing = arrive(pacing, text.slice(0, 20 * Math.floor(at / 500)), false, false);
      }
      pacing = frame(pacing, at, FRAME);
      lengths.push(pacing.released);
    }
    const steps = added(lengths).slice(lengths.findIndex((length) => length > 0));

    expect(Math.max(...steps)).toBe(1);
    // The prototype gives new text in 58% of the frames.
    expect(steps.filter((step) => step > 0).length / steps.length).toBeGreaterThan(0.5);
  });

  it("releases the rest of the text in 400 ms or less when the work ends", () => {
    const waiting = play(arrive(expectText(), "字".repeat(390), false, false), 0, 6).pacing;
    const ended = arrive(waiting, waiting.text, true, false, 6 * FRAME);
    const { lengths } = play(ended, 6 * FRAME, 25);

    expect(waiting.released).toBeLessThan(40);
    expect(lengths[23]).toBe(390);
  });

  it("releases a short rest when the work ends in 400 ms or less", () => {
    const shown = play(arrive(expectText(), "一二三四", false, false), 0, 6).pacing;
    const ended = arrive(shown, shown.text, true, false, 6 * FRAME);

    expect(shown.released).toBe(1);
    expect(play(ended, 6 * FRAME, 24).lengths[23]).toBe(4);
  });

  it("releases the rest by the real time from the end, also with a long frame", () => {
    const waiting = arrive(expectText(), "字".repeat(40), false, false);
    let pacing = frame(arrive(waiting, waiting.text, true, false), 0, FRAME);
    for (const [at, dt] of [[200, 200], [250, 50], [300, 50], [350, 50], [400, 50]] as const) pacing = frame(pacing, at, dt);

    expect(pacing.released).toBe(40);
  });

  it("releases whole code points and counts each one as one character", () => {
    const start = arriveAt(expectText(), "𠮷𠮷𠮷", 6, false, false, 0);
    const once = frame(start, 100, 100);

    expect([once.released, once.text.slice(0, once.released)]).toEqual([2, "𠮷"]);
  });

  it("releases no character after the place that can show now", () => {
    const held = play(arriveAt(expectText(), "一二三**四", 3, false, false, 0), 0, 60).pacing;

    expect(held.released).toBe(3);
  });

  it("gives the same pacing when a frame changes nothing", () => {
    const shown = play(arrive(expectText(), "一二", false, false), 0, 30).pacing;

    expect(frame(shown, 30 * FRAME + 300, FRAME)).toBe(shown);
  });

  it("shows a text at once when the page loads with it", () => {
    expect(shownAtOnce("已经写好的回答。", 8, false)).toMatchObject({ released: 8, batches: [] });
  });

  it("shows a text at once when it does not continue the shown text", () => {
    const shown = play(arrive(expectText(), "第一版回答", false, false), 0, 40).pacing;
    const other = arrive(shown, "另一个回答，从头开始", false, false);

    expect(shown.released).toBe(5);
    expect(other).toMatchObject({ released: 10, batches: [] });
  });

  it("shows a text at once when more than 400 characters wait", () => {
    expect(arrive(expectText(), "字".repeat(400), false, false).released).toBe(0);
    expect(arrive(expectText(), "字".repeat(401), false, false)).toMatchObject({ released: 401, batches: [] });
  });

  it("shows a text at once when it comes whole at the end of the work", () => {
    expect(arrive(expectText(), "完整的回答。", true, false)).toMatchObject({ released: 6, batches: [] });
  });

  it("shows a text at once with reduced motion", () => {
    expect(arrive(expectText(), "回答", false, true)).toMatchObject({ released: 2, batches: [] });
  });

  it("keeps each release as a batch that fades for 180 ms", () => {
    const start = arrive(expectText(), "一二三四五六七八九十", false, false);
    const first = frame(start, 100, 100);
    const second = frame(first, 250, 150);
    const later = frame(second, 300, 1).batches.map((batch) => batch.at);

    expect(first.batches).toEqual([{ start: 0, at: 100 }]);
    expect(second.batches).toEqual([{ start: 0, at: 100 }, { start: first.released, at: 250 }]);
    // A batch leaves 200 ms after its release: the fade starts at the first paint after it.
    expect(later).not.toContain(100);
    expect(later).toContain(250);
  });
});
