import type { CreateChapterPlacement, GetManuscriptTreeResponse, ReplaceAllMatchesRequest }
  from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { TreeRequest } from "./tree-command.ts";
import type { DecidedChange } from "./undone-decision.ts";

export type Tree = GetManuscriptTreeResponse;
export type TreeItem = "chapter" | "volume";

/**
 * A command of the author on the manuscript tree: what the author saw at its target, and what the act makes of it. The
 * target of a create is the id of the new item, which the page makes. 全部替换 is in the same queue, and it changes no tree.
 */
export type AuthorAct =
  | { kind: "rename"; item: TreeItem; target: string; before: string; after: string }
  /** The target goes to the place before or after its neighbour `of`. */
  | { kind: "move"; item: TreeItem; target: string; side: "before" | "after"; of: string }
  /** The Chapter goes to another Volume: before its Chapter `before`, or to its end. */
  | { kind: "move-to-volume"; target: string; volumeId: string; before?: string }
  | { kind: "delete"; item: TreeItem; target: string }
  /** A deleted Chapter comes back with its Volume, when that one is deleted too. */
  | { kind: "restore"; item: TreeItem; target: string }
  | { kind: "create-chapter"; target: string; firstBlockId: string; volumeId: string;
    placement?: CreateChapterPlacement | undefined; title: string }
  | { kind: "create-volume"; target: string; title: string }
  /**
   * 全部替换 of a search, or 替换 of a card of the assistant. `text` is its change of the Chapter `target`, which the page shows.
   * `matches` are the ones of the list of the page that it can change, each with its place in `pairs`.
   */
  | { kind: "replace"; target: string; source: ReplacementSource; text: NonNullable<DecidedChange["text"]>;
    pairs: readonly ReplacementPair[]; matches: readonly ListedMatch[] }
  /** 不换 on the card of the ToolCall `target`. */
  | { kind: "refuse-replacement"; target: string }
  /** The choice of the author for one place of a paragraph in the drawer of the card `target`. No ⌘Z takes it back. */
  | { kind: "choose-place"; target: string; chapterId: string; blockId: string; digest: string; place: number; change: boolean };

/** Where the old and the new words come from: the search of the author, or a card of the assistant. */
export type ReplacementSource = ReplaceAllMatchesRequest["replace_all_matches_input"]["source"];
export interface ReplacementPair { readonly text: string; readonly replacement: string }
export interface ListedMatch { readonly chapterId: string; readonly blockId: string; readonly start: number; readonly pair: number }

export type ReplaceAct = Extract<AuthorAct, { kind: "replace" }>;
export type CreateAct = Extract<AuthorAct, { kind: "create-chapter" | "create-volume" }>;
/** True for a command on the manuscript tree. The others decide the replacement of words. */
export const changesTree = (act: AuthorAct): boolean => act.kind !== "replace" && act.kind !== "refuse-replacement" && act.kind !== "choose-place";
/** True for an act that ⌘Z takes back and that changes no text and no tree. */
export const changesNoText = (act: AuthorAct): boolean => act.kind === "refuse-replacement";
export const isCreate = (act: AuthorAct): act is CreateAct => act.kind === "create-chapter" || act.kind === "create-volume";
/**
 * The Chapter from which the undo of `act` can open another one, or true for each Chapter: the undo of a create or of a
 * restore leaves its Chapter, and the one of the delete of the open Chapter opens that one. The undo of 全部替换 opens none, but
 * it changes the text of each Chapter.
 */
export const leavesOf = (act: AuthorAct, openChapterId: string | undefined): string | true | undefined =>
  act.kind === "create-chapter" || act.kind === "restore" && act.item === "chapter" ? act.target
    : act.kind === "replace" || act.kind === "delete" && act.target === openChapterId ? true : undefined;
/** True when `act` names the item that `create` makes. */
export const usesItemOf = (act: AuthorAct, { target }: CreateAct): boolean => act.target === target
  || act.kind === "move" && act.of === target
  || act.kind === "move-to-volume" && (act.volumeId === target || act.before === target)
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
  /** `session` is the Editor Session of the page. */
  request(tree: Tree, act: Act, session: string): TreeRequest;
  /** What ⌘Z of the act shows. `from` is the tree that the author saw at its press. `undefined`: that tree does not tell it. */
  undone(from: Tree, act: Act): TreeChange | undefined;
}

type Chapter = Tree["volumes"][number]["chapters"][number];
type Row = { title: string; order: string } & ({ volume_id: string } | { chapter_id: string });
export type Place = { item: TreeItem; target: string };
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
const takenOut = (tree: Tree, place: Place): Tree =>
  withList(tree, place, (rows) => numbered(rows.filter((row) => idOf(row) !== place.target)));

type Deleted = NonNullable<Tree["deleted"]>;
const deletedIn = (tree: Tree): Deleted => tree.deleted ?? { chapters: [], volumes: [] };
/** The deleted item, and for a Chapter also its Volume when that one is deleted too. */
const deletedRows = (tree: Tree, { item, target }: Place) => {
  const { chapters, volumes } = deletedIn(tree);
  const chapter = item === "chapter" ? chapters.find((row) => row.chapter_id === target) : undefined;
  const volumeId = item === "chapter" ? chapter?.volume_id : target;
  return { chapter, volume: volumes.find((row) => row.volume_id === volumeId) };
};
/** The title of a deleted item, or undefined for one that is not deleted. */
export const deletedTitle = (tree: Tree, place: Place): string | undefined => {
  const { chapter, volume } = deletedRows(tree, place);
  return place.item === "chapter" ? chapter?.title : volume?.title;
};
/** `tree` with `rows` among the deleted items, or with none of them there. The latest delete is the first one, and its time can still be unknown. */
const withDeleted = (tree: Tree, { chapter, volume }: ReturnType<typeof deletedRows>, there: boolean): Tree => {
  const { chapters, volumes } = deletedIn(tree);
  const latest = ({ deleted_at: time }: Deleted["chapters"][number]) => time === "" ? Infinity : Date.parse(time);
  return { ...tree, deleted: {
    chapters: [...there && chapter !== undefined ? [chapter] : [], ...chapters.filter((row) => row.chapter_id !== chapter?.chapter_id)]
      .sort((left, right) => latest(left) === latest(right) ? 0 : latest(right) - latest(left)),
    volumes: [...there && volume !== undefined ? [volume] : [], ...volumes.filter((row) => row.volume_id !== volume?.volume_id)] } };
};
/** `rows` with `row` before the first live row after it, over the deleted ones between them, or at the end. */
const putBack = <Each extends Row>(tree: Tree, rows: readonly Each[], row: Each): Each[] => {
  const { chapters, volumes } = deletedIn(tree);
  const after = new Map([...chapters.map((each) => [each.chapter_id, each.next_chapter_id] as const),
    ...volumes.map((each) => [each.volume_id, each.next_volume_id] as const)]);
  let next = after.get(idOf(row));
  while (next !== undefined && !rows.some((each) => idOf(each) === next)) next = after.get(next);
  const last = rows.at(-1);
  return between(rows, row, next, last && idOf(last));
};

/** The Volume that has the Chapter `id`. */
const volumeOf = (tree: Tree, id: string) => tree.volumes.find(({ chapters }) => chapters.some((chapter) => chapter.chapter_id === id));
export const hasChapter = (tree: Tree | undefined, id: string): boolean => tree !== undefined && volumeOf(tree, id) !== undefined;
/** The Chapter that the Server opens after the delete of `id`, in the order of `from`: the next one in `left`, or else the one before it. `undefined`: `from` does not have `id`. */
export const nextAfterDelete = (from: Tree, id: string, left: Tree): string | undefined => {
  const ids = from.volumes.flatMap(({ chapters }) => chapters.map((chapter) => chapter.chapter_id)).filter((each) => each === id || hasChapter(left, each));
  const at = ids.indexOf(id);
  return at < 0 ? undefined : ids[at + 1] ?? ids[at - 1];
};
/** `tree` with the Chapter `id` out of its Volume and in the Volume `volumeId`, whose rows `put` gives. */
const moved = (tree: Tree, id: string, volumeId: string, put: (rows: readonly Chapter[], row: Chapter) => Chapter[]): Tree => {
  const row = volumeOf(tree, id)!.chapters.find((chapter) => chapter.chapter_id === id)!;
  return { ...tree, volumes: tree.volumes.map((volume) => volume.volume_id === volumeId ? { ...volume, chapters: put(volume.chapters.filter((each) => each !== row), row) }
    : volume.chapters.includes(row) ? { ...volume, chapters: numbered(volume.chapters.filter((each) => each !== row)) } : volume) };
};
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
      : moved(tree, act.target, act.volumeId, (rows, row) => act.before === undefined ? numbered([...rows, row]) : between(rows, row, act.before, undefined)),
    done: (tree, { target, volumeId, before }) => {
      const ids = chaptersOf(tree, volumeId)?.map(idOf) ?? [];
      const next = before === undefined ? -1 : ids.indexOf(before);
      return ids.includes(target) && (next < 0 || ids.indexOf(target) < next);
    },
    fits: (tree, { target, volumeId, before }) => volumeOf(tree, target) !== undefined && chaptersOf(tree, volumeId) !== undefined
      && (before === undefined || volumeOf(tree, before)?.volume_id === volumeId),
    request: (tree, act) => {
      const { title, order } = rowOf(KINDS["move-to-volume"].apply(tree, act), { item: "chapter", target: act.target })!;
      return { ...base(tree), kind: "update-chapter", chapterId: act.target, volumeId: act.volumeId, title, order };
    },
    undone: (from, act) => {
      const volume = volumeOf(from, act.target);
      if (volume === undefined || volume.volume_id === act.volumeId) return undefined;
      const at = volume.chapters.findIndex((chapter) => chapter.chapter_id === act.target);
      const [volumeId, next, previous] = [volume.volume_id, volume.chapters[at + 1]?.chapter_id, volume.chapters[at - 1]?.chapter_id];
      return (tree) => {
        const rows = chaptersOf(tree, volumeId);
        const place = next ?? previous;
        // Without its Volume or its neighbour there, the Chapter stays where it is.
        return volumeOf(tree, act.target)?.volume_id !== act.volumeId || rows === undefined
          || place !== undefined && !rows.some((chapter) => chapter.chapter_id === place) ? tree
          : moved(tree, act.target, volumeId, (chapters, row) => between(chapters, row, next, previous));
      };
    },
  },
  delete: {
    // The Server refuses the delete of a Volume with Chapters.
    apply: (tree, act) => {
      const rows = listOf(tree, act);
      const at = rows.findIndex((row) => idOf(row) === act.target);
      const row = rows[at];
      if (row === undefined || act.item === "volume" && chaptersOf(tree, act.target)!.length > 0) return tree;
      const [title, after] = [row.title, rows[at + 1]];
      const next = after && idOf(after);
      // The next read of the tree gives the time and the count.
      return withDeleted(takenOut(tree, act), act.item === "volume"
        ? { chapter: undefined, volume: { volume_id: act.target, title, ...next === undefined ? {} : { next_volume_id: next } } }
        : { volume: undefined, chapter: { chapter_id: act.target, volume_id: volumeOf(tree, act.target)!.volume_id, title,
          character_count: "", deleted_at: "", ...next === undefined ? {} : { next_chapter_id: next } } }, true);
    },
    done: (tree, act) => rowOf(tree, act) === undefined,
    fits: (tree, act) => rowOf(tree, act) !== undefined,
    request: (tree, { item, target }) => item === "volume" ? { ...base(tree), kind: "delete-volume", volumeId: target }
      : { ...base(tree), kind: "delete-chapter", chapterId: target },
    undone: (from, act) => {
      const ids = listOf(from, act).map(idOf);
      const at = ids.indexOf(act.target);
      const [next, previous] = [ids[at + 1], ids[at - 1]];
      const volume = from.volumes.find((each) => each.volume_id === act.target);
      const live = (tree: Tree, volumes: Tree["volumes"]) => ({ ...withDeleted(tree, act.item === "volume" ? { chapter: undefined, volume: deletedRows(tree, act).volume }
        : { ...deletedRows(tree, act), volume: undefined }, false), volumes });
      if (volume !== undefined) {
        return (tree) => KINDS.delete.fits(tree, act) ? tree : live(tree, between(tree.volumes, volume, next, previous));
      }
      const [volumeId, chapter] = from.volumes.flatMap((each) => each.chapters.map((row) => [each.volume_id, row] as const))
        .find(([, row]) => row.chapter_id === act.target) ?? [];
      if (chapter === undefined) return undefined;
      return (tree) => KINDS.delete.fits(tree, act) ? tree : live(tree, tree.volumes.map((each) =>
        each.volume_id === volumeId ? { ...each, chapters: between(each.chapters, chapter, next, previous) } : each));
    },
  },
  restore: {
    apply: (tree, act) => {
      if (!KINDS.restore.fits(tree, act)) return tree;
      const rows = deletedRows(tree, act);
      const { chapter, volume } = rows;
      const volumes = volume === undefined ? tree.volumes
        : putBack(tree, tree.volumes, { volume_id: volume.volume_id, title: volume.title, order: "", chapters: [] });
      return { ...withDeleted(tree, rows, false), volumes: chapter === undefined ? volumes : volumes.map((each) =>
        each.volume_id !== chapter.volume_id ? each : { ...each, chapters: putBack(tree, each.chapters,
          { chapter_id: chapter.chapter_id, title: chapter.title, order: "" }) }) };
    },
    done: (tree, act) => rowOf(tree, act) !== undefined,
    fits: (tree, act) => deletedTitle(tree, act) !== undefined,
    request: (tree, { target }) => ({ ...base(tree), kind: "restore", objectId: target }),
    undone: (from, act) => {
      const { chapter, volume } = deletedRows(from, act);
      return (tree) => {
        if (!KINDS.restore.done(tree, act)) return tree;
        const out = takenOut(tree, act);
        // The Volume goes back only with no other Chapter in it.
        const empty = volume !== undefined && (act.item === "volume" || chaptersOf(out, volume.volume_id)?.length === 0);
        return withDeleted(empty ? takenOut(out, { item: "volume", target: volume.volume_id }) : out,
          { chapter, volume: empty ? volume : undefined }, true);
      };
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
    undone: (_from, { target }) => (tree) => takenOut(tree, { item: "chapter", target }),
  },
  "create-volume": {
    apply: (tree, act) => KINDS["create-volume"].done(tree, act) ? tree
      : { ...tree, volumes: numbered([...tree.volumes, { volume_id: act.target, title: act.title, order: "", chapters: [] }]) },
    done: (tree, { target }) => rowOf(tree, { item: "volume", target }) !== undefined,
    fits: () => true,
    request: (tree, { target, title }) => ({ ...base(tree), kind: "create-volume", volumeId: target, title }),
    undone: (_from, { target }) => (tree) => chaptersOf(tree, target)?.length === 0 ? takenOut(tree, { item: "volume", target }) : tree,
  },
  replace: {
    apply: (tree) => tree,
    done: () => false,
    fits: () => true,
    request: (tree, { source }, editorSessionId) => ({ ...base(tree), kind: "replace", editorSessionId, source }),
    undone: () => (tree) => tree,
  },
  "refuse-replacement": {
    apply: (tree) => tree,
    done: () => false,
    fits: () => true,
    request: (tree, { target }) => ({ ...base(tree), kind: "refuse-replacement", toolCallId: target }),
    undone: () => (tree) => tree,
  },
  "choose-place": {
    apply: (tree) => tree,
    done: () => false,
    fits: () => true,
    request: (tree, { target, kind, ...place }) => ({ ...base(tree), ...place, kind, toolCallId: target }),
    undone: () => undefined,
  },
};
export const kindOf = (act: AuthorAct): Kind<AuthorAct> => KINDS[act.kind];

/** The place of a drop: the start of a Volume, or beside its Chapter `of`. */
export type DropPlace = { volumeId: string } & ({ side?: undefined } | { side: "before" | "after"; of: string });
/** The move that puts the Chapter `target` at `place`. None when it is there already, or when the tree does not have the place. */
export function dropOf(tree: Tree, target: string, place: DropPlace): Extract<AuthorAct, { kind: "move" | "move-to-volume" }> | undefined {
  const { volumeId } = place;
  const ids = chaptersOf(tree, volumeId)?.map(idOf);
  if (ids === undefined || volumeOf(tree, target) === undefined) return undefined;
  const from = ids.indexOf(target);
  // The gap between two rows, as the number of the rows above it.
  const gap = place.side === undefined ? 0 : ids.indexOf(place.of) + (place.side === "after" ? 1 : 0);
  if (place.side !== undefined && !ids.includes(place.of) || from >= 0 && (gap === from || gap === from + 1)) return undefined;
  const [above, below] = [ids[gap - 1], ids[gap]];
  if (from < 0) return { kind: "move-to-volume", target, volumeId, ...below === undefined ? {} : { before: below } };
  return { kind: "move", item: "chapter", target, ...gap < from ? { side: "before", of: below! } : { side: "after", of: above! } };
}
