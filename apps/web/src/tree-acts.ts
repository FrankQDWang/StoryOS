import type { CreateChapterPlacement, GetManuscriptTreeResponse }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { TreeRequest } from "./tree-command.ts";

export type Tree = GetManuscriptTreeResponse;
export type TreeItem = "chapter" | "volume";

/**
 * A command of the author on the manuscript tree: what the author saw at its target, and what the act makes of it. The
 * target of a create is the id of the new item, which the page makes.
 */
export type AuthorAct =
  | { kind: "rename"; item: TreeItem; target: string; before: string; after: string }
  /** The target goes to the place before or after its neighbour `of`. */
  | { kind: "move"; item: TreeItem; target: string; side: "before" | "after"; of: string }
  /** The Chapter goes to the end of another Volume. */
  | { kind: "move-to-volume"; target: string; volumeId: string }
  | { kind: "delete"; item: TreeItem; target: string }
  | { kind: "create-chapter"; target: string; firstBlockId: string; volumeId: string;
    placement?: CreateChapterPlacement | undefined; title: string }
  | { kind: "create-volume"; target: string; title: string };

export type CreateAct = Extract<AuthorAct, { kind: "create-chapter" | "create-volume" }>;
export const isCreate = (act: AuthorAct): act is CreateAct => act.kind === "create-chapter" || act.kind === "create-volume";
/**
 * The Chapter from which the undo of `act` can open another one, or true for each Chapter: the undo of a create leaves the
 * new Chapter, and the one of the delete of the open Chapter opens that one.
 */
export const leavesOf = (act: AuthorAct, openChapterId: string | undefined): string | true | undefined =>
  act.kind === "create-chapter" ? act.target : act.kind === "delete" && act.target === openChapterId ? true : undefined;
/** True when `act` names the item that `create` makes. */
export const usesItemOf = (act: AuthorAct, { target }: CreateAct): boolean => act.target === target
  || act.kind === "move" && act.of === target
  || act.kind === "move-to-volume" && act.volumeId === target
  || act.kind === "create-chapter" && (act.volumeId === target || act.placement?.chapter_id === target);

/** A change of what the page shows. It gives a tree back as it is when that has nothing to change. */
export type TreeChange = (tree: Tree) => Tree;

interface Kind<Act> {
  /** The state with the act. */
  apply(tree: Tree, act: Act): Tree;
  /** True when the state has the result of the act already. */
  done(tree: Tree, act: Act): boolean;
  /** True when the target still is as the author saw it. */
  fits(tree: Tree, act: Act): boolean;
  request(tree: Tree, act: Act): TreeRequest;
  /** What ⌘Z of the act shows. `from` is the tree that the author saw at its press. `undefined`: that tree does not tell it. */
  undone(from: Tree, act: Act): TreeChange | undefined;
}

type Chapter = Tree["volumes"][number]["chapters"][number];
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
/** The title of the target, or undefined when it is not there. */
export const titleOf = (tree: Tree, place: Place): string | undefined => rowOf(tree, place)?.title;
const withList = (tree: Tree, { item, target }: Place, change: <Each extends Row>(rows: Each[]) => Each[]): Tree =>
  ({ ...tree, volumes: item === "volume" ? change(tree.volumes) : tree.volumes.map((volume) =>
    volume.chapters.some((chapter) => chapter.chapter_id === target) ? { ...volume, chapters: change(volume.chapters) } : volume) });
/** `rows` with `row` before the row `next`, or with no `next` after the row `previous`. With no such row, `rows` stays as it is. */
const between = <Each extends Row>(rows: readonly Each[], row: Each, next: string | undefined, previous: string | undefined): Each[] => {
  const at = next !== undefined ? rows.findIndex((each) => idOf(each) === next)
    : previous !== undefined ? rows.findIndex((each) => idOf(each) === previous) + 1 || -1 : 0;
  return at < 0 ? [...rows] : numbered([...rows.slice(0, at), row, ...rows.slice(at)]);
};
/** The Volume that has the Chapter `id`. */
const volumeOf = (tree: Tree, id: string) => tree.volumes.find(({ chapters }) => chapters.some((chapter) => chapter.chapter_id === id));
/** `tree` with the Chapter `id` out of its Volume and in the Volume `volumeId`, whose rows `put` gives. */
const moved = (tree: Tree, id: string, volumeId: string, put: (rows: readonly Chapter[], row: Chapter) => Chapter[]): Tree => {
  const row = volumeOf(tree, id)!.chapters.find((chapter) => chapter.chapter_id === id)!;
  return { ...tree, volumes: tree.volumes.map((volume) => volume.volume_id === volumeId ? { ...volume, chapters: put(volume.chapters, row) }
    : volume.chapters.includes(row) ? { ...volume, chapters: numbered(volume.chapters.filter((each) => each !== row)) } : volume) };
};
/** The Volumes of `after` that have a Chapter that was not in them in `before`. */
export const volumesThatGot = (before: Tree, after: Tree): string[] => after.volumes.filter((volume) =>
  volume.chapters.some(({ chapter_id: id }) => volumeOf(before, id)?.volume_id !== volume.volume_id)).map((volume) => volume.volume_id);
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

const KINDS: { [Name in AuthorAct["kind"]]: Kind<Extract<AuthorAct, { kind: Name }>> } = {
  rename: {
    apply: (tree, act) => withList(tree, act, (rows) => rows.map((row) => idOf(row) === act.target ? { ...row, title: act.after } : row)),
    done: (tree, act) => rowOf(tree, act)?.title === act.after,
    fits: (tree, act) => rowOf(tree, act)?.title === act.before,
    request: (tree, act) => update(tree, act, { title: act.after }),
    undone: (_from, act) => {
      const back = { ...act, before: act.after, after: act.before };
      return (tree) => KINDS.rename.fits(tree, back) ? KINDS.rename.apply(tree, back) : tree;
    },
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
    request: (tree, act) => update(tree, act, { order: rowOf(tree, { item: act.item, target: act.of })!.order }),
    undone: (from, act) => {
      // The act takes the target over each row up to `of`, so the first one of them has its place now.
      const rows = listOf(from, act);
      const passed = rows[pair(from, act)[0] + (act.side === "after" ? 1 : -1)];
      if (passed === undefined || KINDS.move.done(from, act)) return undefined;
      const back = { ...act, side: act.side === "after" ? "before" : "after", of: idOf(passed) } as const;
      return (tree) => KINDS.move.apply(tree, back);
    },
  },
  "move-to-volume": {
    apply: (tree, act) => !KINDS["move-to-volume"].fits(tree, act) || KINDS["move-to-volume"].done(tree, act) ? tree
      : moved(tree, act.target, act.volumeId, (rows, row) => numbered([...rows, row])),
    done: (tree, { target, volumeId }) => volumeOf(tree, target)?.volume_id === volumeId,
    fits: (tree, { target, volumeId }) => volumeOf(tree, target) !== undefined && chaptersOf(tree, volumeId) !== undefined,
    request: (tree, { target, volumeId }) => ({ ...base(tree), kind: "update-chapter", chapterId: target, volumeId,
      title: rowOf(tree, { item: "chapter", target })!.title, order: String(chaptersOf(tree, volumeId)!.length + 1) }),
    undone: (from, act) => {
      const volume = volumeOf(from, act.target);
      if (volume === undefined || volume.volume_id === act.volumeId) return undefined;
      const at = volume.chapters.findIndex((chapter) => chapter.chapter_id === act.target);
      const [next, previous] = [volume.chapters[at + 1]?.chapter_id, volume.chapters[at - 1]?.chapter_id];
      return (tree) => {
        const rows = chaptersOf(tree, volume.volume_id);
        const place = next ?? previous;
        // Without its Volume or its neighbour there, the Chapter stays where it is.
        return !KINDS["move-to-volume"].done(tree, act) || rows === undefined
          || place !== undefined && !rows.some((chapter) => chapter.chapter_id === place) ? tree
          : moved(tree, act.target, volume.volume_id, (chapters, row) => between(chapters, row, next, previous));
      };
    },
  },
  delete: {
    // The Server refuses the delete of a Volume with Chapters.
    apply: (tree, act) => act.item === "volume" && (chaptersOf(tree, act.target)?.length ?? 0) > 0 ? tree
      : withList(tree, act, (rows) => numbered(rows.filter((row) => idOf(row) !== act.target))),
    done: (tree, act) => rowOf(tree, act) === undefined,
    fits: (tree, act) => rowOf(tree, act) !== undefined,
    request: (tree, { item, target }) => item === "volume" ? { ...base(tree), kind: "delete-volume", volumeId: target }
      : { ...base(tree), kind: "delete-chapter", chapterId: target },
    undone: (from, act) => {
      const ids = listOf(from, act).map(idOf);
      const at = ids.indexOf(act.target);
      const [next, previous] = [ids[at + 1], ids[at - 1]];
      const volume = from.volumes.find((each) => each.volume_id === act.target);
      if (volume !== undefined) {
        return (tree) => KINDS.delete.fits(tree, act) ? tree : { ...tree, volumes: between(tree.volumes, volume, next, previous) };
      }
      const [volumeId, chapter] = from.volumes.flatMap((each) => each.chapters.map((row) => [each.volume_id, row] as const))
        .find(([, row]) => row.chapter_id === act.target) ?? [];
      if (chapter === undefined) return undefined;
      return (tree) => KINDS.delete.fits(tree, act) ? tree : { ...tree, volumes: tree.volumes.map((each) =>
        each.volume_id === volumeId ? { ...each, chapters: between(each.chapters, chapter, next, previous) } : each) };
    },
  },
  "create-chapter": {
    apply: (tree, act) => KINDS["create-chapter"].done(tree, act) ? tree : { ...tree, volumes: tree.volumes.map((volume) => {
      if (volume.volume_id !== act.volumeId) return volume;
      const chapters = [...volume.chapters];
      const next = chapters.findIndex(({ chapter_id: id }) => id === act.placement?.chapter_id);
      chapters.splice(next < 0 ? chapters.length : act.placement?.kind === "after" ? next + 1 : next, 0,
        { chapter_id: act.target, title: act.title, order: "" });
      return { ...volume, chapters: numbered(chapters) };
    }) },
    done: (tree, { target }) => rowOf(tree, { item: "chapter", target }) !== undefined,
    fits: (tree, { volumeId, placement }) => {
      const chapters = chaptersOf(tree, volumeId);
      return placement === undefined ? chapters !== undefined
        : chapters?.some((chapter) => chapter.chapter_id === placement.chapter_id) === true;
    },
    request: (tree, { target, firstBlockId, volumeId, placement, title }) =>
      ({ ...base(tree), kind: "create-chapter", chapterId: target, firstBlockId, volumeId, placement, title }),
    undone: (_from, { target }) => (tree) => KINDS.delete.apply(tree, { kind: "delete", item: "chapter", target }),
  },
  "create-volume": {
    apply: (tree, act) => KINDS["create-volume"].done(tree, act) ? tree
      : { ...tree, volumes: numbered([...tree.volumes, { volume_id: act.target, title: act.title, order: "", chapters: [] }]) },
    done: (tree, { target }) => rowOf(tree, { item: "volume", target }) !== undefined,
    fits: () => true,
    request: (tree, { target, title }) => ({ ...base(tree), kind: "create-volume", volumeId: target, title }),
    undone: (_from, { target }) => (tree) => KINDS.delete.apply(tree, { kind: "delete", item: "volume", target }),
  },
};
export const kindOf = (act: AuthorAct): Kind<AuthorAct> => KINDS[act.kind];
