import { useLayoutEffect, useRef } from "react";

import type { ExportVolumeRow } from "./export-selection.ts";
import { BoxCheckSymbol, BoxPartSymbol, FoldSymbol } from "./ui-symbols.tsx";

/**
 * The list of 选择卷和章 (docs/design/ui-standards.md, "Export card"): each Volume with a check of three states, and its
 * Chapters while it is open. Each row is a checkbox, so Tab reaches it and Space changes it.
 */
export function ExportChapterList({ rows, selected, onSelected, open, onOpen }: {
  rows: readonly ExportVolumeRow[];
  selected: ReadonlySet<string>;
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
  const change = (keys: readonly string[], on: boolean) => {
    const next = new Set(selected);
    for (const key of keys) {
      if (on) next.add(key);
      else next.delete(key);
    }
    onSelected(next);
  };
  return (
    <div ref={list} className="export-list soft-edge" data-export-list="">
      {rows.map((volume) => {
        const keys = volume.chapters.map((chapter) => chapter.key);
        const count = keys.filter((key) => selected.has(key)).length;
        const expanded = open.has(volume.volumeId);
        return (
          <div key={volume.volumeId} className="export-volume" data-export-volume={volume.volumeId}>
            <div className="export-row export-volume-row">
              <button type="button" className="export-fold" aria-expanded={expanded}
                aria-label={expanded ? "折叠卷" : "展开卷"} data-export-fold={volume.volumeId}
                onClick={() => {
                  const next = new Set(open);
                  if (expanded) next.delete(volume.volumeId);
                  else next.add(volume.volumeId);
                  onOpen(next);
                }}>
                <FoldSymbol />
              </button>
              <Check title={volume.title} checked={count === keys.length} mixed={count > 0 && count < keys.length}
                onChange={(on) => change(keys, on)} />
              <small>{keys.length} 章</small>
            </div>
            {expanded ? volume.chapters.map((chapter) => (
              <div key={chapter.key} className="export-row export-chapter-row" data-export-chapter={chapter.key}>
                <Check title={chapter.title} checked={selected.has(chapter.key)} mixed={false}
                  onChange={(on) => change([chapter.key], on)} />
              </div>
            )) : null}
          </div>
        );
      })}
    </div>
  );
}

function Check({ title, checked, mixed, onChange }: {
  title: string; checked: boolean; mixed: boolean; onChange: (on: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (input.current !== null) input.current.indeterminate = mixed;
  }, [mixed]);
  return (
    <label className="export-check" title={title}>
      {/* A Volume in the middle state selects each of its Chapters at the next change. */}
      <input ref={input} type="checkbox" checked={checked} onChange={() => onChange(mixed || !checked)} />
      <span className="export-check-mark">{mixed ? <BoxPartSymbol /> : checked ? <BoxCheckSymbol /> : null}</span>
      <span className="export-check-name">{title}</span>
    </label>
  );
}
