import { expect, it } from "vitest";

import { createSaveLane, type LaneStep } from "../../src/save-lane.ts";

/** A lane whose timers end only when the test says so. */
function lane(ends: LaneStep[]) {
  const pauses: number[] = [];
  let end: (() => void) | undefined;
  const own = createSaveLane(async () => ends.shift() ?? "rest", { clearTimeoutImpl: () => {},
    setTimeoutImpl: (callback, timeout) => { end = callback; return pauses.push(timeout); } });
  /** The end of the pause that runs, after each step of before it. */
  const waits = async () => {
    await new Promise((resolve) => { setTimeout(resolve, 0); });
    const now = end;
    end = undefined;
    return now;
  };
  return { own, pauses, waits };
}

it("repeats a step with no answer after 250 ms, 500 ms, and then longer to 5 s, and again after 250 ms after an answer", async () => {
  const { own, pauses, waits } = lane([...Array<LaneStep>(7).fill("no_answer"), "next", "no_answer", "no_answer"]);
  own.wake();
  for (let end = await waits(); end !== undefined; end = await waits()) end();
  expect(pauses).toEqual([250, 500, 1000, 2000, 4000, 5000, 5000, 250, 500]);
  own.close();
});

it("goes again at once at an act of the author, and then waits 250 ms", async () => {
  const { own, pauses, waits } = lane(["no_answer", "no_answer", "no_answer"]);
  own.wake();
  (await waits())!();
  await waits();
  own.now();
  await waits();
  expect(pauses).toEqual([250, 500, 250]);
  own.close();
});
