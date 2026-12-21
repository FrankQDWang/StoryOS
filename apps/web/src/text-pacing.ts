/** The pacing of a text that grows while a Run works (ADR 0145): the constants of the stream prototype of #2495. */
export const TEXT_PACING = {
  // The interval of the Run reads: the rate releases the waiting characters in this time.
  targetDelayMs: 500,
  minRate: 10,
  maxRate: 300,
  // The rate goes up with this time constant and down at once.
  rampMs: 150,
  drainMs: 400,
  catchUpChars: 400,
  fadeMs: 180,
} as const;

// The fade starts at the first paint after a release.
const BATCH_MS = TEXT_PACING.fadeMs + 20;

/** The characters released at `at`, from `start` to the start of the next batch or to the released length. */
export type InkBatch = { readonly start: number; readonly at: number };

/**
 * The pacing of one text: `released` characters of `text` show, and characters up to `bound` can show now. The
 * positions are in UTF-16 units, and a release moves by whole code points. `endAt` and `endFrom` are the time of the
 * end and the released length then.
 */
export type Pacing = {
  readonly text: string;
  readonly bound: number;
  readonly released: number;
  readonly ended: boolean;
  readonly rate: number;
  readonly budget: number;
  readonly batches: readonly InkBatch[];
  readonly endAt?: number;
  readonly endFrom?: number;
};

export function shownAtOnce(text: string, bound: number, ended: boolean): Pacing {
  return { text, bound, released: bound, ended, rate: 0, budget: 0, batches: [] };
}

/** The pacing of a text that has not come yet: its first characters are paced. */
export function expectText(): Pacing {
  return shownAtOnce("", 0, false);
}

/** The number of code points of `text` from `from` to `to`. */
export function codePoints(text: string, from: number, to: number): number {
  let count = 0;
  for (let at = from; at < to; at += text.codePointAt(at)! > 0xffff ? 2 : 1) count += 1;
  return count;
}

/** The pacing after a read at the time `now` gives `text`, of which `bound` characters can show now. */
export function arrive(pacing: Pacing, text: string, bound: number, ended: boolean, reduced: boolean,
  now: number): Pacing {
  if (reduced || (ended && pacing.text === "") || !text.startsWith(pacing.text.slice(0, pacing.released))
    || codePoints(text, pacing.released, Math.max(pacing.released, bound)) > TEXT_PACING.catchUpChars) {
    return shownAtOnce(text, bound, ended);
  }
  return { ...pacing, text, bound, ended,
    ...ended && pacing.endAt === undefined ? { endAt: now, endFrom: pacing.released } : {} };
}

/** The pacing after one frame of `dtMs` at the time `now`. It is the same object when nothing changed. */
export function frame(pacing: Pacing, now: number, dtMs: number): Pacing {
  const kept = pacing.batches.filter((batch) => now - batch.at < BATCH_MS);
  const batches = kept.length === pacing.batches.length ? pacing.batches : kept;
  const backlog = codePoints(pacing.text, pacing.released, Math.max(pacing.released, pacing.bound));
  if (backlog === 0) {
    return batches === pacing.batches && pacing.rate === 0 ? pacing
      : { ...pacing, rate: 0, budget: Math.min(pacing.budget, 0.99), batches };
  }
  // A long frame (a hidden tab) counts as 100 ms.
  const dt = Math.min(dtMs, 100) / 1000;
  const c = TEXT_PACING;
  const wanted = Math.min(c.maxRate, Math.max(c.minRate, backlog / (c.targetDelayMs / 1000)));
  const risen = pacing.rate + (wanted - pacing.rate) * (1 - Math.exp(-dt * 1000 / c.rampMs));
  const rate = Math.max(Math.min(wanted, risen), c.minRate);
  const budget = pacing.budget + rate * dt;
  // After the end, the real time gives the least part of the rest that shows at the next paint.
  const { endAt, endFrom } = pacing;
  const drained = endAt === undefined || endFrom === undefined ? 0
    : Math.ceil(codePoints(pacing.text, endFrom, pacing.bound) * Math.min(1, (now + dtMs - endAt) / c.drainMs))
      - codePoints(pacing.text, endFrom, pacing.released);
  // The small sum keeps a whole character that the rounding of the frame times cut.
  const count = Math.min(backlog, Math.max(Math.floor(budget + 1e-9), drained));
  if (count === 0) return { ...pacing, rate, budget, batches };
  let released = pacing.released;
  for (let shown = 0; shown < count; shown++) released += pacing.text.codePointAt(released)! > 0xffff ? 2 : 1;
  return { ...pacing, rate, budget: Math.max(0, budget - count), released,
    batches: [...batches, { start: pacing.released, at: now }] };
}

/** True when each character that can show now shows and no release fades. */
export function pacingDone(pacing: Pacing): boolean {
  return pacing.released >= pacing.bound && pacing.batches.length === 0;
}
