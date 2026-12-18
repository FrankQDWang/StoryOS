import type { GetManuscriptTreeResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { NewTreeItem } from "./tree-change.ts";

type Tree = GetManuscriptTreeResponse;
type NewChapter = Extract<NewTreeItem, { kind: "create-chapter" }>;

/**
 * One row of a Chapter. `key` is its identity in the list: the Chapter id, or the key of the page for a Chapter that the
 * page created (#2363). The row keeps that key when the Server gives the Chapter id. `chapterId` is absent until then.
 */
export type ExportChapterRow = { key: string; title: string; chapterId?: string };
export type ExportVolumeRow = { volumeId: string; title: string; chapters: ExportChapterRow[] };

/**
 * The rows of the list in the order of the tree. A Volume with no Chapter has no row (#2363). `landed` has the Chapter
 * id of each create that the Server applied while the card was open, by its key.
 */
export function exportRows(tree: Tree, newRows: readonly NewTreeItem[], landed: ReadonlyMap<string, string>):
  ExportVolumeRow[] {
  const keyOf = new Map([...landed].map(([key, id]) => [id, key]));
  const shown = new Set(tree.volumes.flatMap((volume) => volume.chapters.map((chapter) => chapter.chapter_id)));
  const created = newRows.filter((row): row is NewChapter => row.kind === "create-chapter")
    .filter((row) => !shown.has(landed.get(row.key) ?? ""));
  return tree.volumes.map((volume) => {
    const chapters: ExportChapterRow[] = volume.chapters.map((chapter) =>
      ({ key: keyOf.get(chapter.chapter_id) ?? chapter.chapter_id, title: chapter.title, chapterId: chapter.chapter_id }));
    for (const row of created) {
      if (row.volumeId !== volume.volume_id) continue;
      const at = placeOf(chapters, row);
      const id = landed.get(row.key);
      chapters.splice(at < 0 ? chapters.length : at, 0,
        { key: row.key, title: row.title, ...id === undefined ? {} : { chapterId: id } });
    }
    return { volumeId: volume.volume_id, title: volume.title, chapters };
  }).filter((volume) => volume.chapters.length > 0);
}

/** The index of a new Chapter in its Volume, as `changedTree` puts it, or -1 for the end. */
function placeOf(chapters: readonly ExportChapterRow[], created: NewChapter): number {
  const { placement } = created;
  if (placement === undefined) return -1;
  const next = chapters.findIndex((chapter) => chapter.chapterId === placement.chapter_id);
  return next < 0 ? -1 : placement.kind === "after" ? next + 1 : next;
}

/**
 * The Chapter ids of `selected` in the order of the rows, after the wait for the work of the page. A new Chapter has the
 * id that its create gave. A selected Chapter that the Server no longer has stays, so that the Server refuses the
 * selection and the author sees it.
 */
export function selectedChapterIds(selected: ReadonlySet<string>, rows: readonly ExportVolumeRow[],
  landed: ReadonlyMap<string, string>): string[] {
  return rows.flatMap((volume) => volume.chapters.flatMap((row) => {
    if (!selected.has(row.key)) return [];
    const id = row.chapterId ?? landed.get(row.key);
    return id === undefined ? [] : [id];
  }));
}
