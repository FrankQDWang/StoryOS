import { useLayoutEffect, useRef } from "react";

import type { GetManuscriptTreeResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { chapterTitles } from "./chapter-number.ts";
import { BoxCheckSymbol, BoxPartSymbol, FoldSymbol } from "./ui-symbols.tsx";

/**
 * The list of 选择卷和章 (docs/design/ui-standards.md, "Export card"): each Volume with a check of three states, and its
 * Chapters while it is open. Each row is a checkbox, so Tab reaches it and Space changes it.
 */
export function ExportChapterList({ rows, selected, locked, onSelected, open, onOpen }: {
  rows: GetManuscriptTreeResponse["volumes"];
  selected: ReadonlySet<string>;
  /** While the export waits, the selection and the open Volumes take no change. */
  locked: boolean;
  onSelected: (next: ReadonlySet<string>) => void;
  open: ReadonlySet<string>;
  onOpen: (next: ReadonlySet<string>) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  // At its first show, the list shows the first selected Chapter.
  useLayoutEffect(() => {
    list.current?.querySelector<HTMLElement>("[data-export-chapter] input:checked")
      ?.closest<HTMLElement>("[data-export-chapter]")?.scrollIntoView({ block: "nearest" });
  }, []);
  const change = (ids: readonly string[], on: boolean) => {
    if (locked) return;
    const next = new Set(selected);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    onSelected(next);
  };
  const titles = chapterTitles({ volumes: rows });
  return (
    <div ref={list} className="export-list soft-edge">
      {rows.map((volume) => {
        const ids = volume.chapters.map((chapter) => chapter.chapter_id);
        const count = ids.filter((id) => selected.has(id)).length;
        const expanded = open.has(volume.volume_id);
        return (
          <div key={volume.volume_id} className="export-volume" data-export-volume={volume.volume_id}>
            <div className="export-row export-volume-row">
              <button type="button" className="export-fold" aria-expanded={expanded} aria-disabled={locked}
                aria-label={`${expanded ? "折叠" : "展开"} ${volume.title}`} data-export-fold={volume.volume_id}
                onClick={() => {
                  if (locked) return;
                  const next = new Set(open);
                  if (expanded) next.delete(volume.volume_id);
                  else next.add(volume.volume_id);
                  onOpen(next);
                }}>
                <FoldSymbol />
              </button>
              <Check title={volume.title} locked={locked} checked={count === ids.length}
                mixed={count > 0 && count < ids.length} onChange={(on) => change(ids, on)} />
              <small>{ids.length} 章</small>
            </div>
            {expanded ? volume.chapters.map((chapter) => (
              <div key={chapter.chapter_id} className="export-row export-chapter-row" data-export-chapter={chapter.chapter_id}>
                <Check title={titles.get(chapter.chapter_id)!.shown} locked={locked} checked={selected.has(chapter.chapter_id)} mixed={false}
                  onChange={(on) => change([chapter.chapter_id], on)} />
              </div>
            )) : null}
          </div>
        );
      })}
    </div>
  );
}

function Check({ title, locked, checked, mixed, onChange }: {
  title: string; locked: boolean; checked: boolean; mixed: boolean; onChange: (on: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (input.current !== null) input.current.indeterminate = mixed;
  }, [mixed]);
  return (
    <label className="export-check" title={title}>
      {/* A Volume in the middle state selects each of its Chapters at the next change. */}
      <input ref={input} type="checkbox" checked={checked} aria-disabled={locked}
        onChange={(event) => {
          // A press clears the middle state of the box. It comes back at once, and a change of the selection sets it.
          event.currentTarget.indeterminate = mixed;
          onChange(mixed || !checked);
        }} />
      <span className="export-check-mark">{mixed ? <BoxPartSymbol /> : checked ? <BoxCheckSymbol /> : null}</span>
      <span className="export-check-name">{title}</span>
    </label>
  );
}
