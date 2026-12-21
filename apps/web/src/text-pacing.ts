/**
 * The pacing of a text that grows while a Run works (ADR 0145). The page keeps the text that came in a buffer and
 * releases characters at each frame, at a rate that follows the size of the buffer, so the text shows at a constant
 * rate between two reads. The constants are those of the stream prototype of issue 2495.
 */
export const TEXT_PACING = {
  // The buffer that the pacing keeps, as a time: the rate is the waiting characters in this time.
  targetDelayMs: 500,
  // The limits of the rate, in characters each second, while characters wait.
  minRate: 10,
  maxRate: 300,
  // The rate goes up with this time constant, and it goes down at once, so the buffer does not become empty.
  rampMs: 150,
  // After the end of the work, the waiting characters show in this time.
  drainMs: 400,
  // More waiting characters than this show at once.
  catchUpChars: 400,
  // The fade of the characters of one release.
  fadeMs: 180,
} as const;

// The fade of a release starts at the first paint after it, so its batch stays one frame more than the fade.
const BATCH_MS = TEXT_PACING.fadeMs + 20;

/** The characters released at `at`: from `start` to the start of the next batch, or to the released length. */
export type InkBatch = { readonly start: number; readonly at: number };

/**
 * The state of the pacing of one text. `released` characters of `text` show. `batches` are the releases that still
 * fade, the oldest first. `rate` is in characters each second, and `budget` keeps the part of a character that the last
 * frame did not release.
 */
export type Pacing = {
  readonly text: string;
  readonly released: number;
  readonly ended: boolean;
  readonly rate: number;
  readonly budget: number;
  readonly drainRate: number;
  readonly batches: readonly InkBatch[];
};

/** The pacing of a text that shows at once, with no fade. */
export function shownAtOnce(text: string, ended: boolean): Pacing {
  return { text, released: text.length, ended, rate: 0, budget: 0, drainRate: 0, batches: [] };
}

/** The pacing of a text that has not come yet: its first characters are paced. */
export function expectText(): Pacing {
  return shownAtOnce("", false);
}

/**
 * The pacing after a read gives the complete `text` so far. `ended` is true when the work ended. A text that does not
 * continue the shown text, more than 400 waiting characters, a text that comes whole at the end of the work, and
 * reduced motion show at once.
 */
export function arrive(pacing: Pacing, text: string, ended: boolean, reduced: boolean): Pacing {
  if (reduced || (ended && pacing.text === "") || !text.startsWith(pacing.text.slice(0, pacing.released))
    || text.length - pacing.released > TEXT_PACING.catchUpChars) return shownAtOnce(text, ended);
  // At the end, the waiting characters show in the drain time or less.
  const drainRate = ended && !pacing.ended ? (text.length - pacing.released) / (TEXT_PACING.drainMs / 1000)
    : pacing.drainRate;
  return { ...pacing, text, ended, drainRate };
}

/**
 * The pacing after one frame of `dtMs` at the time `now`. `silent(text, at)` gives the number of characters from `at`
 * that show nothing, such as the marks of a Markdown text: they go with the next character that shows and cost no
 * time of the rate.
 */
export function frame(pacing: Pacing, now: number, dtMs: number,
  silent: (text: string, at: number) => number = () => 0): Pacing {
  const batches = pacing.batches.filter((batch) => now - batch.at < BATCH_MS);
  const backlog = pacing.text.length - pacing.released;
  if (backlog <= 0) {
    return batches.length === pacing.batches.length && pacing.rate === 0 ? pacing
      : { ...pacing, rate: 0, budget: Math.min(pacing.budget, 0.99), batches };
  }
  // A long frame (a hidden tab) counts as 100 ms.
  const dt = Math.min(dtMs, 100) / 1000;
  const c = TEXT_PACING;
  const wanted = Math.min(c.maxRate, Math.max(c.minRate, backlog / (c.targetDelayMs / 1000)));
  const risen = pacing.rate + (wanted - pacing.rate) * (1 - Math.exp(-dt * 1000 / c.rampMs));
  const rate = Math.max(Math.min(wanted, risen), c.minRate, pacing.drainRate);
  const budget = pacing.budget + rate * dt;
  // The small sum keeps a whole character that the rounding of the frame times cut.
  const count = Math.min(backlog, Math.floor(budget + 1e-9));
  if (count === 0) return { ...pacing, rate, budget, batches };
  const { text } = pacing;
  let released = Math.min(text.length, pacing.released + silent(text, pacing.released));
  const start = released;
  for (let shown = 0; shown < count && released < text.length; shown++) {
    released += 1;
    released = Math.min(text.length, released + silent(text, released));
  }
  return { ...pacing, rate, budget: Math.max(0, budget - count), released,
    batches: start === text.length ? batches : [...batches, { start, at: now }] };
}

/** True when the whole text shows and no release fades. */
export function pacingDone(pacing: Pacing): boolean {
  return pacing.released === pacing.text.length && pacing.batches.length === 0;
}
