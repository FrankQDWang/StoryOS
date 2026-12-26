import type { CreateChapterPlacement, GetManuscriptTreeResponse }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { TreeEffect, TreeRequest } from "./tree-command.ts";

export type Tree = GetManuscriptTreeResponse;
export type TreeItem = "chapter" | "volume";

/**
 * A command of the author on the manuscript tree: what the author saw at its target, and what the act makes of it. The
 * target of a create is the identity of the page for its row, because the Server gives the id with its answer.
 */
export type AuthorAct =
  | { kind: "rename"; item: TreeItem; target: string; before: string; after: string }
  /** The target goes to the place before or after its neighbour `of`. */
  | { kind: "move"; item: TreeItem; target: string; side: "before" | "after"; of: string }
  | { kind: "delete"; item: TreeItem; target: string }
  | { kind: "create-chapter"; target: string; volumeId: string; placement?: CreateChapterPlacement | undefined; title: string }
  | { kind: "create-volume"; target: string; title: string };

/** The row of a create that has no id of the Server yet. */
export type NewTreeItem = Extract<AuthorAct, { kind: "create-chapter" | "create-volume" }>;
export const isCreate = (act: AuthorAct): act is NewTreeItem => act.kind === "create-chapter" || act.kind === "create-volume";

let creates = 0;
/** A new identity of the page for the row of a create. */
export const newCreateKey = (): string => `create-${++creates}`;

interface Kind<Act> {
  /** The state with the act. A create has no id, so only its landing puts the item into the state. */
  apply(tree: Tree, act: Act): Tree;
  /** True when the state has the result of the act already. */
  done(tree: Tree, act: Act): boolean;
  /** True when the target still is as the author saw it. */
  fits(tree: Tree, act: Act): boolean;
  /** True when the act was made on the result of `earlier`, so that it ends when `earlier` fails. */
  needs(act: Act, earlier: AuthorAct): boolean;
  request(tree: Tree, act: Act): TreeRequest;
  land(tree: Tree, act: Act, effect: TreeEffect): Tree;
}

type Row = { title: string; order: string } & ({ volume_id: string } | { chapter_id: string });
type Place = { item: TreeItem; target: string };
const idOf = (row: Row) => "volume_id" in row ? row.volume_id : row.chapter_id;
const numbered = <Each extends { order: string }>(rows: readonly Each[]): Each[] =>
  rows.map((row, index) => row.order === String(index + 1) ? row : { ...row, order: String(index + 1) });
const chaptersOf = (tree: Tree, volumeId: string) => tree.volumes.find((volume) => volume.volume_id === volumeId)?.chapters;
/** The list that has the target, or an empty one. */
const listOf = (tree: Tree, { item, target }: Place): readonly Row[] =>
  (item === "volume" ? [tree.volumes] : tree.volumes.map((volume) => volume.chapters))
    .find((rows: readonly Row[]) => rows.some((row) => idOf(row) === target)) ?? [];
const rowOf = (tree: Tree, place: Place) => listOf(tree, place).find((row) => idOf(row) === place.target);
const withList = (tree: Tree, { item, target }: Place, change: <Each extends Row>(rows: Each[]) => Each[]): Tree =>
  ({ ...tree, volumes: item === "volume" ? change(tree.volumes) : tree.volumes.map((volume) =>
    volume.chapters.some((chapter) => chapter.chapter_id === target) ? { ...volume, chapters: change(volume.chapters) } : volume) });
/** The places of the target and of its neighbour in their list, -1 for one that is not there. */
const pair = (tree: Tree, act: Place & { of: string }) => {
  const ids = listOf(tree, act).map(idOf);
  return [ids.indexOf(act.target), ids.indexOf(act.of)] as const;
};
const base = (tree: Tree) => ({ projectId: tree.project_scope.project_id, expectedTreeRevision: tree.tree_revision });
const update = (tree: Tree, { item, target }: Place, change: { title?: string; order?: string }): TreeRequest => {
  const { title, order } = { ...rowOf(tree, { item, target })!, ...change };
  return item === "volume" ? { ...base(tree), kind: "update-volume", volumeId: target, title, order }
    : { ...base(tree), kind: "update-chapter", chapterId: target, title, order };
};
const landed = (tree: Tree, { tree_revision }: TreeEffect): Tree => ({ ...tree, tree_revision });
const never = () => false;

const KINDS: { [Name in AuthorAct["kind"]]: Kind<Extract<AuthorAct, { kind: Name }>> } = {
  rename: {
    apply: (tree, act) => withList(tree, act, (rows) => rows.map((row) => idOf(row) === act.target ? { ...row, title: act.after } : row)),
    done: (tree, act) => rowOf(tree, act)?.title === act.after,
    fits: (tree, act) => rowOf(tree, act)?.title === act.before,
    needs: (act, earlier) => earlier.kind === "rename" && earlier.target === act.target,
    request: (tree, act) => update(tree, act, { title: act.after }),
    land: (tree, act, effect) => landed(KINDS.rename.apply(tree, act), effect),
  },
  move: {
    apply: (tree, act) => !KINDS.move.fits(tree, act) || KINDS.move.done(tree, act) ? tree : withList(tree, act, (rows) => {
      const [from, to] = pair(tree, act);
      const next = [...rows];
      next.splice(to, 0, ...next.splice(from, 1));
      return numbered(next);
    }),
    done: (tree, act) => {
      const [at, of] = pair(tree, act);
      return at >= 0 && of >= 0 && (act.side === "before" ? at < of : at > of);
    },
    fits: (tree, act) => pair(tree, act).every((at) => at >= 0),
    // A move after a failed one still goes to the place that the author chose.
    needs: never,
    request: (tree, act) => update(tree, act, { order: rowOf(tree, { item: act.item, target: act.of })!.order }),
    land: (tree, act, effect) => landed(KINDS.move.apply(tree, act), effect),
  },
  delete: {
    // The Server refuses the delete of a Volume with Chapters.
    apply: (tree, act) => act.item === "volume" && (chaptersOf(tree, act.target)?.length ?? 0) > 0 ? tree
      : withList(tree, act, (rows) => numbered(rows.filter((row) => idOf(row) !== act.target))),
    done: (tree, act) => rowOf(tree, act) === undefined,
    fits: (tree, act) => rowOf(tree, act) !== undefined,
    needs: never,
    request: (tree, { item, target }) => item === "volume" ? { ...base(tree), kind: "delete-volume", volumeId: target }
      : { ...base(tree), kind: "delete-chapter", chapterId: target },
    land: (tree, act, effect) => landed(KINDS.delete.apply(tree, act), effect),
  },
  "create-chapter": {
    apply: (tree) => tree,
    done: never,
    fits: (tree, { volumeId, placement }) => {
      const chapters = chaptersOf(tree, volumeId);
      return placement === undefined ? chapters !== undefined
        : chapters?.some((chapter) => chapter.chapter_id === placement.chapter_id) === true;
    },
    needs: never,
    request: (tree, { volumeId, placement, title }) => ({ ...base(tree), kind: "create-chapter", volumeId, placement, title }),
    land: (tree, { volumeId, placement, title }, effect) => landed({ ...tree, volumes: tree.volumes.map((volume) => {
      if (volume.volume_id !== volumeId || !("chapter_id" in effect)
        || volume.chapters.some((chapter) => chapter.chapter_id === effect.chapter_id)) return volume;
      const chapters = [...volume.chapters];
      chapters.splice(placeOf(chapters.map((chapter) => chapter.chapter_id), placement), 0,
        { chapter_id: effect.chapter_id, title, order: "" });
      return { ...volume, chapters: numbered(chapters) };
    }) }, effect),
  },
  "create-volume": {
    apply: (tree) => tree,
    done: never,
    fits: () => true,
    needs: never,
    request: (tree, { title }) => ({ ...base(tree), kind: "create-volume", title }),
    land: (tree, { title }, effect) => landed(!("volume_id" in effect) || rowOf(tree, { item: "volume", target: effect.volume_id }) !== undefined
      ? tree : { ...tree, volumes: numbered([...tree.volumes, { volume_id: effect.volume_id, title, order: "", chapters: [] }]) }, effect),
  },
};
export const kindOf = (act: AuthorAct): Kind<AuthorAct> => KINDS[act.kind];

/** The index in `ids` of a new Chapter with `placement`: the end, or beside its neighbour. */
export function placeOf(ids: readonly (string | undefined)[], placement: CreateChapterPlacement | undefined): number {
  const next = placement === undefined ? -1 : ids.indexOf(placement.chapter_id);
  return next < 0 ? ids.length : placement?.kind === "after" ? next + 1 : next;
}
