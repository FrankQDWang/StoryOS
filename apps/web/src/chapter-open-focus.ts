/**
 * The focus at the open of a Chapter (docs/design/ui-standards.md, "Manuscript"). A choice of the author that opens a
 * Chapter (its row in the contents, a search match, the location of a Proposal, a source link of the settings card) records the
 * focus of the page for its jump. A later act of the author (a key, a text input, a composition, or a press), or a later
 * choice, ends the latest jump: its Chapter opens, and the focus and the selection stay where the author is.
 */
interface Choice {
  at: Element | null;
  ended: boolean;
  /** The Chapter itself and no place in it, so it opens at the last place of the author. */
  chapter: boolean;
  /** Its Chapter opened, so the choice tells nothing about a later open. */
  opened?: true;
}

const choices = new WeakMap<object, Choice>();
/** The latest choice of this page. A load has none. */
export const pageChoice: { latest: Choice | undefined } = { latest: undefined };
const acts = new Set<() => void>();
let listening = false;

// An ended jump keeps no element.
const endLatest = () => {
  if (pageChoice.latest === undefined) return;
  pageChoice.latest.ended = true;
  pageChoice.latest.at = null;
};

/** A press of a modifier key alone is no act of the author. */
export const isModifierKey = (event: Event): boolean =>
  event instanceof KeyboardEvent && ["Shift", "Control", "Alt", "Meta"].includes(event.key);

const acted = (event: Event) => {
  if (isModifierKey(event)) return;
  endLatest();
  for (const act of acts) act();
};

function listen() {
  if (listening) return;
  listening = true;
  for (const kind of ["keydown", "beforeinput", "compositionstart", "pointerdown"]) {
    document.addEventListener(kind, acted, true);
  }
}

/**
 * Calls `act` at each act of the author, before the key or the press reaches its target, until the returned stop. The
 * key or the press of a choice reaches its target after this, so its jump starts after the act.
 */
export function onAuthorAct(act: () => void): () => void {
  listen();
  acts.add(act);
  return () => { acts.delete(act); };
}

/** Records the focus of the page at the choice of `jump`. */
export function chooseJump(jump: object): void {
  listen();
  endLatest();
  pageChoice.latest = { at: document.activeElement, ended: false, chapter: false };
  choices.set(jump, pageChoice.latest);
}

/** Records the choice of a Chapter: its row, which has the focus, or a link of the address, with no element. */
export function chooseChapter(at: Element | null): void {
  listen();
  endLatest();
  pageChoice.latest = { at, ended: false, chapter: true };
}

/** The Chapter of the latest choice opened, or its jump showed. */
export function jumpOpens(): void {
  if (pageChoice.latest !== undefined) pageChoice.latest.opened = true;
}

/** The Chapter of the latest choice did not open, so the Chapter from before opens at the last place of the author. */
export function choiceFails(): void {
  if (pageChoice.latest !== undefined) pageChoice.latest.chapter = true;
}

const opening = () => pageChoice.latest?.opened === true ? undefined : pageChoice.latest;

/** True when a Chapter that opens now opens for a jump, also for one that a later act ended. */
export const opensForJump = (): boolean => opening()?.chapter === false;

/** True when a later act of the author ended the jump. */
export const jumpEnded = (jump: object | undefined): boolean => jump !== undefined && choices.get(jump)?.ended === true;

/**
 * True when the focus of the page is free, in an editor, or still on `at`, the element that had it at the choice of the
 * author. A move of the focus by the author or by the page keeps the focus where it is.
 */
function focusCanMove(at: Element | null | undefined): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || active.closest("[data-manuscript-editor]") !== null || active === at;
}

/**
 * The one decision on each caret or selection that the editor takes when a Chapter opens, at that time: the editor
 * shows the jump (its caret or selection with the focus, the scroll, the landing mark, and the focused look of a
 * candidate) only when the author did not end it and the focus can move. A jump that the editor showed keeps its mark.
 */
export const showsJump = (jump?: object): boolean => !jumpEnded(jump) && focusCanMove(jump && choices.get(jump)?.at);

/** The same decision for a Chapter that opens at the last place of the author, after a load or the latest choice. */
export const showsLastPlace = (): boolean => opening()?.ended !== true && focusCanMove(opening()?.at);

/**
 * Records the choice of a Chapter that opens after the wait of an Author Undo. It is over when the author moved the focus
 * after the press at `pressed`. It runs before the view changes: a field that goes away with its view leaves the focus
 * free, and the next letters must not go into the Chapter.
 */
export function chapterAfterWait(pressed: Element | null): void {
  const moved = !focusCanMove(pressed);
  chooseChapter(pressed);
  if (moved) endLatest();
}

const dropRepeat = (event: KeyboardEvent) => {
  if (event.type === "keydown" && event.repeat) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  for (const kind of ["keydown", "keyup"] as const) document.removeEventListener(kind, dropRepeat, true);
};

/** The key that gives the focus to the text can still be down. Its repeats do not go into the text. */
export function dropHeldKey(): void {
  for (const kind of ["keydown", "keyup"] as const) document.addEventListener(kind, dropRepeat, true);
}
