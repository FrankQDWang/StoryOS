import type { HistoryMove } from "./chapter-edit-history.ts";
import type { ShownWork, WorkEnd } from "./shown-work.ts";

export interface HeldPress {
  readonly move: HistoryMove;
  /** The Chapter of the press. With none, the press is for the Chapter that the page shows at the end of its wait. */
  readonly chapterId?: string | undefined;
  /** The element that had the focus at the press. */
  readonly pressed: Element | null;
  /** The Author Undo Frontier that the press goes on with. */
  readonly after?: string | null | undefined;
  /** Ends the press as work of the page, which starts at its key. An export of that time follows it (#2342). */
  readonly work?: ((end: WorkEnd) => void) | undefined;
}

/**
 * The presses of ⌘Z and ⇧⌘Z that wait for an open step of the page, in the order of the author (ADR 0152). The page has
 * one list, so a press stays when the page starts its editor again or opens another Chapter. A press leaves it in three
 * ways: the page does it, a ⇧⌘Z takes a ⌘Z away, or `end` tells the author.
 */
export class HeldPresses {
  #presses: HeldPress[] = [];
  #shown = 0;
  #wakes = 0;
  #tells = false;
  readonly #listeners = new Set<() => void>();
  readonly #takes: () => boolean;
  /** The press whose Author Undo runs, also after the end of its editor part. The next one starts at its outcome. */
  runs: HeldPress | undefined;
  /** Shows the sentence of a press that ends with no undo. The view that shows the page gives it. */
  tell: (() => void) | undefined;
  /** Gets each ⌘Z as work of the page. The view that shows the page gives it. */
  shownWork: Pick<ShownWork, "start"> | undefined;

  /** `takes` is false in a read-only tab (ADR 0166), which holds no press. */
  constructor(takes: () => boolean = () => true) { this.#takes = takes; }

  get next(): HeldPress | undefined { return this.#presses[0]; }
  get undoWaits(): boolean { return this.#presses.some(({ move }) => move === "undo"); }
  /** The count of the first presses whose result the page shows (ADR 0153). Each one is a ⌘Z. */
  get shown(): number { return this.#shown; }
  /** True when a ⌘Z waits whose result the page does not show. */
  get hiddenWaits(): boolean { return this.#presses.slice(this.#shown).some(({ move }) => move === "undo"); }
  /** The count of the first presses that are a ⌘Z in the Chapter `chapterId`. */
  undosIn(chapterId: string | undefined): number {
    const other = this.#presses.findIndex((press) => press.move !== "undo"
      || press.chapterId !== undefined && press.chapterId !== chapterId);
    return other === -1 ? this.#presses.length : other;
  }
  /** The page shows the results of the first `count` presses now. */
  show(count: number): void {
    if (count === this.#shown) return;
    this.#shown = count;
    this.#changed();
  }

  /** A ⇧⌘Z takes the ⌘Z before it away. */
  hold(press: HeldPress): void {
    if (!this.#takes()) return;
    if (press.move === "redo" && this.#presses.at(-1)?.move === "undo") this.#presses.pop()!.work?.("gone");
    else this.#presses.push(press.move === "undo" ? { ...press, work: this.shownWork?.start() } : press);
    this.#shown = Math.min(this.#shown, this.#presses.length);
    this.#changed();
  }

  /** The page does the next press now. */
  take(): void {
    this.#presses.shift();
    this.#shown = Math.max(0, this.#shown - 1);
    this.#changed();
  }

  /**
   * The undo of `press` took nothing back yet, so it is the next one again. False when a ⇧⌘Z took it away. The page shows
   * the first `shown` presses then.
   */
  putBack(press: HeldPress, shown = 0): boolean {
    const waits = this.#presses[0]?.move !== "redo";
    if (waits) this.#presses.unshift(press);
    else {
      this.#presses.shift();
      press.work?.("gone");
    }
    this.#shown = waits ? shown : 0;
    this.#changed();
    return waits;
  }

  /** Ends the next press alone, and tells it: the presses after it came after the command that ends it. */
  endNext(): void {
    this.next?.work?.("not_saved");
    this.take();
    queueMicrotask(() => { this.tell?.(); });
  }

  /**
   * Ends each press, and tells it when a ⌘Z waited. With `told`, the author has the sentence of the undo before them, or
   * nothing is there to take back.
   */
  end(told?: "told"): void {
    this.#shown = 0;
    this.endHidden(told);
  }

  /**
   * As `end`, for the presses after the first `keeps` ones: the ones that do not show. A command of the page waits for
   * the ones that show.
   */
  endHidden(told?: "told", keeps = this.#shown): void {
    const ended = this.#presses.splice(keeps);
    const waited = ended.some(({ move }) => move === "undo");
    for (const { work } of ended) work?.("not_saved");
    this.#changed();
    // The act that ended them first ends an earlier sentence.
    if (waited && told === undefined) queueMicrotask(() => { this.tell?.(); });
  }

  /** Ends each press of the Chapter `chapterId`, which the author left. Gives true when a ⌘Z was one of them. */
  endOf(chapterId: string): boolean {
    const left = this.#presses.filter((press) => press.chapterId === chapterId);
    for (const { work } of left) work?.("not_saved");
    this.#presses = this.#presses.filter((press) => press.chapterId !== chapterId);
    this.#shown = 0;
    this.#changed();
    return left.some(({ move }) => move === "undo");
  }

  /** The page itself goes from the Chapter `from` to `to`, and the presses of `from` go with it. */
  goTo(from: string, to: string | undefined): void {
    this.#presses = this.#presses.map((press) => press.chapterId === from ? { ...press, chapterId: to } : press);
  }

  /** A step of the page ended with no change of a view, so the editor looks at its presses again. */
  wake(): void {
    this.#wakes += 1;
    this.#changed();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };
  version = (): string => `${this.undoWaits}:${this.hiddenWaits}:${this.#wakes}`;

  // A press that the page does at once changes no view.
  #changed(): void {
    if (this.#tells) return;
    this.#tells = true;
    queueMicrotask(() => {
      this.#tells = false;
      for (const listener of [...this.#listeners]) listener();
    });
  }
}
