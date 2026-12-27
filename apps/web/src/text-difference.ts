import { movedBlocks } from "./earlier-base-catch-up.ts";
import { captureManuscriptChange, flattenChapterBody, paragraphsEqual, type CapturedManuscriptEdit, type ManuscriptParagraph }
  from "./manuscript-doc.ts";

const idOf = (block: ManuscriptParagraph) => block.manuscript_block_id;

/**
 * The edits that change `before` to `after`, each in the form that the editor captures for one input. One capture gives the
 * whole change when it can. Else the Blocks that moved go first, and then each Block that stays gives one edit with the
 * Blocks after it that leave and that are new. When no input moved a Block, the edits name no Block that no input changed,
 * and they are not more than the inputs. The result is `undefined` when a change has no form.
 */
export function unitsBetween(before: readonly ManuscriptParagraph[], after: readonly ManuscriptParagraph[])
  : CapturedManuscriptEdit[] | undefined {
  const units: CapturedManuscriptEdit[] = [];
  let now = before;
  const step = (next: readonly ManuscriptParagraph[]): boolean => {
    if (paragraphsEqual(now, next)) return true;
    const unit = captureManuscriptChange(now, next);
    if (unit === undefined) return false;
    units.push(unit);
    now = next;
    return true;
  };
  if (step(after)) return units;
  const had = new Set(before.map(idOf));
  const has = new Set(after.map(idOf));
  const move = (id: string, to: (rest: readonly ManuscriptParagraph[]) => number): void => {
    const next = now.filter((block) => idOf(block) !== id);
    const at = to(next);
    next.splice(at, 0, now.find((block) => idOf(block) === id)!);
    if (paragraphsEqual(now, next)) return;
    units.push({ kind: "move_block", manuscript_block_id: id, to_index: at, resultingBlocks: next,
      resultingBody: flattenChapterBody(next) });
    now = next;
  };
  const stays = after.filter((block) => had.has(idOf(block)));
  const moved = movedBlocks(before, after);
  for (const [index, block] of stays.entries()) {
    const earlier = stays[index - 1];
    if (moved.has(idOf(block))) move(idOf(block), (rest) => earlier === undefined ? 0
      : rest.findIndex((item) => idOf(item) === idOf(earlier)) + 1);
  }
  // A Block that leaves joins into the Block before it, so a Block that stays goes to the start.
  const first = stays[0];
  if (first !== undefined && !has.has(idOf(now[0]!))) move(idOf(first), () => 0);
  /** The new Blocks of `after` from `from` to the next Block that stays. */
  const newFrom = (from: number): readonly ManuscriptParagraph[] => {
    let end = from;
    while (end < after.length && !had.has(idOf(after[end]!))) end += 1;
    return after.slice(from, end);
  };
  // The Blocks of `now` before `at` are the ones of `after`. With no Block that stays, the first Block takes the new ones,
  // and it joins into the last of them at the end.
  let at = 0;
  for (const [index, block] of (first === undefined ? [{ ...now[0]!, text: "" }] : stays).entries()) {
    let end = at + 1;
    while (end < now.length && !has.has(idOf(now[end]!))) end += 1;
    // A new Block comes only after another Block, so the new Blocks at the start go in after this one, which then moves.
    const front = index === 0 ? newFrom(0) : [];
    const region = [block, ...front, ...newFrom(at + front.length + 1)];
    if (!paragraphsEqual(now.slice(at, end), region)
      && !step([...now.slice(0, at), ...region, ...now.slice(end)])) return undefined;
    if (front.length > 0) move(idOf(block), () => front.length);
    at += region.length;
  }
  return step(after) ? units : undefined;
}
