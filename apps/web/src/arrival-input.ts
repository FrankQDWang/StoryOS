import type { ChapterText } from "./chapter-copies.ts";
import type { InputMark } from "./chapter-edit-history.ts";
import type { CapturedEdit, EditorSessionWritingController } from "./editor-session-writing.ts";
import type { InputOrigin } from "./editor-types.ts";
import type { KeptCaret } from "./kept-caret.ts";
import { AUTHOR_EDIT_MAX_UNITS } from "./author-edit-limit.ts";
import type { ManuscriptParagraph } from "./manuscript-doc.ts";
import type { ShownWork, WorkEnd } from "./shown-work.ts";

/**
 * The input kinds that an Arriving Chapter does not accept (ADR 0105). A change of the first line is accepted: Backspace
 * at the start of an indented paragraph makes it flush before a join (ADR 0126).
 */
const REFUSED_ORIGINS: ReadonlySet<unknown> = new Set<InputOrigin>(["move_block", "retype_block", "cut", "drop"]);

/** The part of the Editor Session Writing Controller that the editor uses for input, and the input check. */
export interface ArrivalSink extends Pick<EditorSessionWritingController,
  "capture" | "setComposing" | "fail" | "canAcceptInput" | "showSaving"> {
  /** True when the Arriving Chapter accepts an input of the transaction origin `origin`. */
  accepts(origin: unknown): boolean;
  /** The editor gives each selection, so the editor of the hand-over can keep the caret. */
  select(caret: KeptCaret): void;
  /** The editor gives each change of its focus, so that the editor of a newer text can keep the focus. */
  focus(focused: boolean): void;
}

/** A selection in the editor document, as ProseMirror positions. */
export interface EditorSelection {
  readonly anchor: number;
  readonly head: number;
}

/** One captured edit of Arrival Input, with its origin and the blocks after it. */
export interface HeldEdit {
  readonly edit: CapturedEdit;
  readonly origin: InputOrigin;
  readonly blocks: readonly ManuscriptParagraph[];
  readonly mark?: InputMark | undefined;
}

/**
 * The author input in one Arriving Chapter (ADR 0105). It is only in the memory of the tab: it is not in the Local
 * Edit Journal and not in the Pending Edit Projection.
 */
export interface ArrivalInput extends ArrivalSink {
  readonly chapterId: string;
  /** The title and the Revision of the copy that the author types on. */
  readonly title: string;
  readonly revisionId: string;
  held(): readonly HeldEdit[];
  /** True when the author typed: a held edit, or the text of an IME composition. */
  hasInput(): boolean;
  /** The text that the Arriving Chapter shows: the copy with each held edit and the open composition. */
  blocks(): readonly ManuscriptParagraph[];
  /** True after a stop. The input then accepts no more edit. */
  stopped(): boolean;
  /** True while an IME composition is open. The hand-over waits for its end (ADR 0105). */
  composing(): boolean;
  /** The last selection in the Arriving Chapter. The next editor finds it by its paragraph, also in a newer text. */
  caret(): KeptCaret | undefined;
  /** True while the editor of the Arriving Chapter has the focus. */
  focused(): boolean;
  /** The caret that its editor takes, with the focus, when it starts: the one of an earlier input. */
  readonly startsAt: { current: KeptCaret | undefined };
  /** The caret for the editor of the hand-over: the last one at the first call. */
  handsOver(): { current: KeptCaret | undefined };
  stop(): void;
  /** Ends the work of the input: the writing controller took it (`saved`), or the notice shows it (`not_saved`). */
  end(end: Exclude<WorkEnd, "gone">): void;
  subscribe(listener: () => void): () => void;
  /** A number that each change makes larger. */
  version(): number;
}

/**
 * `caret` is the caret of an earlier input of the same Arriving Chapter whose editor had the focus. `work` gets the
 * input as work of the page from its first letter (#2342).
 */
export function createArrivalInput(chapterId: string, copy: ChapterText, caret?: KeptCaret,
  work?: Pick<ShownWork, "start">): ArrivalInput {
  const held: HeldEdit[] = [];
  let shown = copy.blocks;
  // The text with an open IME composition, which is not a held edit until the composition ends.
  let composed: readonly ManuscriptParagraph[] | undefined;
  let halted = false;
  let composition = false;
  let selected: KeptCaret | undefined;
  let handedOver: { current: KeptCaret | undefined } | undefined;
  let hasFocus = false;
  let version = 0;
  const listeners = new Set<() => void>();
  let ended: ((end: WorkEnd) => void) | undefined;
  const changed = () => {
    if (ended === undefined && input.hasInput()) ended = work?.start();
    if (ended !== undefined && !input.hasInput()) {
      ended("gone");
      ended = undefined;
    }
    version += 1;
    for (const listener of listeners) listener();
  };
  const input: ArrivalInput = {
    chapterId,
    title: copy.title,
    revisionId: copy.revisionId,
    // The bound of the in-memory submission queue applies to Arrival Input too.
    accepts: (origin) => !halted && held.length < AUTHOR_EDIT_MAX_UNITS && !REFUSED_ORIGINS.has(origin),
    capture(edit, origin, mark) {
      if (!input.accepts(origin)) return;
      if (edit.kind !== "candidate_selection") shown = edit.resultingBlocks;
      held.push({ edit, origin, blocks: shown, mark });
      composed = undefined;
      changed();
    },
    // An Arriving Chapter shows no suggestion, so it has no candidate input and no Author Undo.
    canAcceptInput: () => false,
    // The end of a composition gives its edit to `capture`, or no edit when the author cancelled it. After a stop,
    // `capture` accepts no edit, so the text of the composition stays in the shown text for the notice.
    setComposing(composing) {
      composition = composing;
      if (composing) return;
      if (halted && composed !== undefined) shown = composed;
      composed = undefined;
      changed();
    },
    select(selection) { selected = selection; },
    focus(focused) { hasFocus = focused; },
    showSaving(blocks) {
      if (blocks === undefined) return;
      composed = blocks;
      changed();
    },
    fail: () => { input.stop(); },
    held: () => held,
    hasInput: () => held.length > 0 || composed !== undefined || shown !== copy.blocks,
    blocks: () => composed ?? shown,
    stopped: () => halted,
    composing: () => composition,
    caret: () => selected,
    focused: () => hasFocus,
    startsAt: { current: caret },
    handsOver: () => handedOver ??= { current: selected },
    end(end) { ended?.(end); },
    stop() {
      if (halted) return;
      halted = true;
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    version: () => version,
  };
  return input;
}
