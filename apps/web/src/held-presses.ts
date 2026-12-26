import type { HistoryMove } from "./chapter-edit-history.ts";

export interface HeldPress {
  readonly move: HistoryMove;
  /** The Chapter of the press. With none, the press is for the Chapter that the page shows at the end of its wait. */
  readonly chapterId?: string | undefined;
  /** The element that had the focus at the press. */
  readonly pressed: Element | null;
  /** The Author Undo Frontier that the press goes on with. */
  readonly after?: string | null | undefined;
}

/**
 * The presses of ⌘Z and ⇧⌘Z that wait for an open step of the page, in the order of the author (ADR 0152). The page has
 * one list, so a press stays when the page starts its editor again or opens another Chapter. A press leaves it in three
 * ways: the page does it, a ⇧⌘Z takes a ⌘Z away, or `end` tells the author.
 */
export class HeldPresses {
  #presses: HeldPress[] = [];
  #wakes = 0;
  #tells = false;
  readonly #listeners = new Set<() => void>();
  /** The press whose Author Undo runs, also after the end of its editor part. The next one starts at its outcome. */
  runs: HeldPress | undefined;
  /** Shows the sentence of a press that ends with no undo. The view that shows the page gives it. */
  tell: (() => void) | undefined;

  get next(): HeldPress | undefined { return this.#presses[0]; }
  get undoWaits(): boolean { return this.#presses.some(({ move }) => move === "undo"); }

  /** A ⇧⌘Z takes the ⌘Z before it away. */
  hold(press: HeldPress): void {
    if (press.move === "redo" && this.#presses.at(-1)?.move === "undo") this.#presses.pop();
    else this.#presses.push(press);
    this.#changed();
  }

  /** The page does the next press now. */
  take(): void {
    this.#presses.shift();
    this.#changed();
  }

  /** The undo of `press` took nothing back yet, so it is the next one again. False when a ⇧⌘Z took it away. */
  putBack(press: HeldPress): boolean {
    const waits = this.#presses[0]?.move !== "redo";
    if (waits) this.#presses.unshift(press);
    else this.#presses.shift();
    this.#changed();
    return waits;
  }

  /** Ends the next press alone, and tells it: the presses after it came after the command that ends it. */
  endNext(): void {
    this.take();
    queueMicrotask(() => { this.tell?.(); });
  }

  /**
   * Ends each press, and tells it when a ⌘Z waited. With `told`, the author has the sentence of the undo before them, or
   * nothing is there to take back.
   */
  end(told?: "told"): void {
    const waited = this.undoWaits;
    this.#presses = [];
    this.#changed();
    // The act that ended them first ends an earlier sentence.
    if (waited && told === undefined) queueMicrotask(() => { this.tell?.(); });
  }

  /** Ends each press of the Chapter `chapterId`, which the author left. Gives true when a ⌘Z was one of them. */
  endOf(chapterId: string): boolean {
    const left = this.#presses.filter((press) => press.chapterId === chapterId);
    this.#presses = this.#presses.filter((press) => press.chapterId !== chapterId);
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
  version = (): string => `${this.undoWaits}:${this.#wakes}`;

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
