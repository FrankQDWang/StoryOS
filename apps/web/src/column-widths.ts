/** The widths of the tree column and the assistant column (docs/design/ui-standards.md, "Workspace"). */

export type Side = "tree" | "assistant";

/** The widths that the author gave. A missing side has its standard width. */
export type KeptWidths = Partial<Record<Side, number>>;

/** One column: its width and the limits of its divider at this window width. */
export interface Column {
  value: number;
  min: number;
  max: number;
}

const TREE_MIN = 200;
const TREE_MAX = 360;
const ASSISTANT_MIN = 320;
const RAIL = 44;
const MANUSCRIPT_MIN = 480;
const MANUSCRIPT_MIN_COLLAPSED = 560;
const KEY = "column_widths";

const clamp = (value: number, min: number, max: number) => Math.round(Math.max(min, Math.min(max, value)));

/** The standard widths: `clamp(220px, 17.5vw, 268px)` and `clamp(340px, 27.1vw, 404px)`. */
const standardWidths = (width: number): Record<Side, number> =>
  ({ tree: clamp(width * .175, 220, 268), assistant: clamp(width * .271, 340, 404) });

const assistantMax = (width: number, tree: number) =>
  Math.max(ASSISTANT_MIN, Math.min(Math.floor(width / 2), width - tree - MANUSCRIPT_MIN));

const treeMax = (width: number, right: number, collapsed: boolean) =>
  Math.max(TREE_MIN, Math.min(TREE_MAX, width - right - (collapsed ? MANUSCRIPT_MIN_COLLAPSED : MANUSCRIPT_MIN)));

/**
 * The two columns in a workspace of `width`. The manuscript keeps 480 px, or 560 px beside the collapsed assistant.
 * When the window becomes smaller, the assistant gives its width first, then the tree, down to their limits.
 */
export function columnLayout(kept: KeptWidths, width: number, collapsed: boolean): Record<Side, Column> {
  const standard = standardWidths(width);
  const wanted = kept.tree ?? standard.tree;
  const assistant = clamp(kept.assistant ?? standard.assistant, ASSISTANT_MIN, assistantMax(width, wanted));
  const right = collapsed ? RAIL : assistant;
  const tree = clamp(wanted, TREE_MIN, treeMax(width, right, collapsed));
  return {
    tree: { value: tree, min: TREE_MIN, max: treeMax(width, right, collapsed) },
    assistant: { value: assistant, min: ASSISTANT_MIN, max: assistantMax(width, tree) },
  };
}

/**
 * The kept widths after the author moves the divider of `side` to `value`, or gives it the standard width when `value`
 * is undefined. A change starts from what the author sees: it changes only its column and the manuscript, so a column
 * that the window made narrower than its kept width keeps its shown width. Undefined when nothing changes.
 */
export function changedWidths(kept: KeptWidths, width: number, collapsed: boolean, side: Side,
  value: number | undefined): KeptWidths | undefined {
  const layout = columnLayout(kept, width, collapsed);
  const standard = standardWidths(width);
  const target = clamp(value ?? standard[side], layout[side].min, layout[side].max);
  if (target === layout[side].value && (value !== undefined || kept[side] === undefined)) return undefined;
  const next = { ...kept };
  if (value === undefined) delete next[side];
  else next[side] = target;
  const other: Side = side === "tree" ? "assistant" : "tree";
  // The collapsed assistant shows no width, so it keeps its kept width.
  if (!(collapsed && other === "assistant") && layout[other].value !== (kept[other] ?? standard[other])) {
    next[other] = layout[other].value;
  }
  return next;
}

const valid = (side: Side, value: unknown): value is number => typeof value === "number" && Number.isFinite(value)
  && value >= (side === "tree" ? TREE_MIN : ASSISTANT_MIN) && (side === "assistant" || value <= TREE_MAX);

/** The widths that the browser keeps for all Projects. A damaged value gives the standard width of its side. */
export function readKeptWidths(): KeptWidths {
  let stored: unknown;
  try {
    stored = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
  if (typeof stored !== "object" || stored === null) return {};
  const record = stored as Record<string, unknown>;
  return Object.fromEntries((["tree", "assistant"] as const)
    .filter((side) => valid(side, record[side])).map((side) => [side, record[side]]));
}

/** Keeps the widths for the next page. A refused write keeps them for this page only. */
export function keepWidths(widths: KeptWidths): void {
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(widths));
  } catch {
    // The widths stay in the state of the page.
  }
}
