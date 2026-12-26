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
 * one list, so a press stays when the page starts its editor again or opens another Chapter.
 */
export class HeldPresses {
  #presses: HeldPress[] = [];
  #wakes = 0;
  #tells = false;
  readonly #listeners = new Set<() => void>();
  /**
   * The Server runs `press` for the editor part `by`. The next press starts when the page has the outcome of this one.
   */
  runs: { readonly by: object; readonly press: HeldPress } | undefined;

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

  /** The undo of `press` took nothing back yet, so it is the next one again. */
  putBack(press: HeldPress): void {
    if (this.#presses[0]?.move === "redo") this.#presses.shift();
    else this.#presses.unshift(press);
    this.#changed();
  }

  /** The editor part of `run` ended before its command went out. The next part has the Frontier from its open. */
  startAgain(run: HeldPresses["runs"]): void {
    if (run !== undefined) this.putBack({ ...run.press, after: undefined });
  }

  /** Ends each press. Gives true when a ⌘Z waited. */
  end(): boolean {
    const waited = this.undoWaits;
    this.#presses = [];
    this.#changed();
    return waited;
  }

  /** The page itself opens the Chapter `chapterId`, so the presses go with it. */
  goTo(chapterId: string | undefined): void {
    this.#presses = this.#presses.map((press) => ({ ...press, chapterId }));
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
