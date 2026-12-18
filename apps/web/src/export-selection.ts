import type { GetManuscriptTreeResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { NewTreeItem } from "./tree-change.ts";

type Tree = GetManuscriptTreeResponse;
type NewChapter = Extract<NewTreeItem, { kind: "create-chapter" }>;

/** One row of a Chapter: a Chapter of the tree, or a new Chapter that the page shows before the Server gives its id. */
export type ExportChapterRow = { key: string; title: string; created?: NewChapter };
export type ExportVolumeRow = { volumeId: string; title: string; chapters: ExportChapterRow[] };

const newChapterKey = (index: number) => `new-chapter-${index}`;

/** The rows of the list in the order of the tree. A Volume with no Chapter has no row (#2363). */
export function exportRows(tree: Tree, newRows: readonly NewTreeItem[]): ExportVolumeRow[] {
  const created = newRows.flatMap((row, index) => row.kind === "create-chapter"
    ? [{ key: newChapterKey(index), title: row.title, created: row }] : []);
  return tree.volumes.map((volume) => {
    const chapters: ExportChapterRow[] = volume.chapters.map((chapter) =>
      ({ key: chapter.chapter_id, title: chapter.title }));
    for (const row of created) {
      if (row.created.volumeId !== volume.volume_id) continue;
      const at = placeOf(chapters.map((chapter) => chapter.key), row.created);
      chapters.splice(at < 0 ? chapters.length : at, 0, row);
    }
    return { volumeId: volume.volume_id, title: volume.title, chapters };
  }).filter((volume) => volume.chapters.length > 0);
}

/** The index of a new Chapter in its Volume, as `changedTree` puts it, or -1 for the end. */
function placeOf(chapterIds: readonly string[], created: NewChapter): number {
  const { placement } = created;
  if (placement === undefined) return -1;
  const next = chapterIds.indexOf(placement.chapter_id);
  return next < 0 ? -1 : placement.kind === "after" ? next + 1 : next;
}

/**
 * The Chapter ids of `selected` in the order of the rows, after the wait for the work of the page. A new Chapter has the
 * id that its create gave. A selected Chapter that the Server no longer has stays, so that the Server refuses the
 * selection and the author sees it.
 */
export function selectedChapterIds(selected: ReadonlySet<string>, rows: readonly ExportVolumeRow[],
  createdId: (item: NewTreeItem) => string | undefined): string[] {
  return rows.flatMap((volume) => volume.chapters.flatMap((row) => {
    if (!selected.has(row.key)) return [];
    const id = row.created === undefined ? row.key : createdId(row.created);
    return id === undefined ? [] : [id];
  }));
}
