/**
 * The focus at the open of a Chapter (docs/design/ui-standards.md, "Manuscript"). A choice of the author that opens a
 * Chapter at a place (a search match, the location of a Proposal, a source link of the settings card) records the
 * focus of the page for its jump. A later key, text input, composition, or press of the author, or a later choice, ends
 * the latest jump: its Chapter opens, and the focus and the selection stay where the author is.
 */
interface Choice { at: Element | null; ended: boolean }

const choices = new WeakMap<object, Choice>();
let latest: Choice | undefined;
let listening = false;

const end = (event: Event) => {
  if (event instanceof KeyboardEvent && ["Shift", "Control", "Alt", "Meta"].includes(event.key)) return;
  if (latest !== undefined) latest.ended = true;
};

/** Records the focus of the page at the choice of `jump`. The key or the press of the choice comes before this. */
export function chooseJump(jump: object): void {
  if (!listening) {
    listening = true;
    for (const kind of ["keydown", "beforeinput", "compositionstart", "pointerdown"]) {
      document.addEventListener(kind, end, true);
    }
  }
  if (latest !== undefined) latest.ended = true;
  latest = { at: document.activeElement, ended: false };
  choices.set(jump, latest);
}

/** True when a later act of the author ended the jump. */
export const jumpEnded = (jump: object | undefined): boolean => jump !== undefined && choices.get(jump)?.ended === true;

/**
 * The one rule of the take of the focus at the open of a Chapter: the editor takes it only when the focus of the page is
 * free, in an editor, or still on the element that had it at the choice of `jump`. A move of the focus by the author
 * or by the page keeps the focus where it is.
 */
export function focusCanMove(jump?: object): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || active.closest("[data-manuscript-editor]") !== null
    || (jump !== undefined && active === choices.get(jump)?.at);
}
