import type { HistoryMove } from "./chapter-edit-history.ts";
import type { ShownWork, WorkEnd } from "./shown-work.ts";

/**
 * The presses of ⌘Z from while no editor can tell what they take back: during the open of a Chapter. The next editor does them.
 * A ⇧⌘Z counts back, so it takes the ⌘Z before it away.
 */
export class UndoPresses {
  #count = 0;
  #end: ((end: WorkEnd) => void) | undefined;
  readonly #listeners = new Set<() => void>();
  /** True when this page has an act to take back, in each Chapter. */
  readonly #hasAct: () => boolean;
  /** Gets each ⌘Z as work of the page (#2342). The view that shows the page gives it. */
  shownWork: Pick<ShownWork, "start"> | undefined;

  constructor(hasAct: () => boolean) { this.#hasAct = hasAct; }

  /** Below zero, it is the count of the presses of ⇧⌘Z. */
  get count(): number { return this.#count; }
  /** True when a ⌘Z counts: with an act of this page to take back, or with a press that it follows. */
  get takesUndo(): boolean { return this.#count !== 0 || this.#hasAct(); }
  add(move: HistoryMove): void { if (move === "redo" || this.takesUndo) this.#set(this.#count + (move === "undo" ? 1 : -1), "gone"); }
  /** The editor does the next press now. */
  take(): HistoryMove | undefined {
    if (this.#count === 0) return undefined;
    const move = this.#count > 0 ? "undo" : "redo";
    this.#set(this.#count - Math.sign(this.#count), "gone");
    return move;
  }
  /** Ends each press with no undo. True when a ⌘Z was one of them. */
  end(): boolean {
    const waited = this.#count > 0;
    this.#set(0, "not_saved");
    return waited;
  }
  #set(count: number, end: WorkEnd): void {
    if (count === this.#count) return;
    this.#count = count;
    if (count > 0) this.#end ??= this.shownWork?.start();
    else {
      this.#end?.(end);
      this.#end = undefined;
    }
    for (const listener of [...this.#listeners]) listener();
  }
  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };
}
