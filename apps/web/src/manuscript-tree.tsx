import { Fragment, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { GetManuscriptTreeResponse, CreateChapterPlacement } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ActFailure, SentRequest } from "./author-queue.ts";
import { exportRows } from "./export-selection.ts";
import { InlineCreateForm } from "./inline-create-form.tsx";
import { Menu } from "./menu.tsx";
import { SymbolButton } from "./symbol-button.tsx";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "./historical-acknowledgement.ts";
import { newCreateKey } from "./tree-acts.ts";
import { TreeItemActions } from "./tree-item-actions.tsx";
import { focusIsFree, TREE_CHANGED_SENTENCE, type TreeChanges } from "./tree-change.ts";
import {
  ChapterSymbol, CreateAboveSymbol, CreateBelowSymbol, FoldSymbol, PlusSymbol, VolumeSymbol,
} from "./ui-symbols.tsx";

const PLUS_MENU_WIDTH = 232;

/** A form of a new Chapter or Volume. `key` is the identity of its row. */
interface CreateForm {
  key: string;
  place: { kind: "create-chapter"; volumeId: string; placement?: CreateChapterPlacement } | { kind: "create-volume" };
  /** A create that failed: its sentence, the typed title, and its request when it got no answer. */
  failure?: { sentence: string; title: string; focus: boolean; lost: SentRequest | undefined };
}
const createSentence = (kind: CreateForm["place"]["kind"], failure: ActFailure): string => ({
  refused: kind === "create-chapter" ? "无法在此位置创建章，请检查目录。" : "无法创建卷，请检查标题。",
  conflicted: kind === "create-chapter" ? "目录已改变，请取消后重新选择位置。" : TREE_CHANGED_SENTENCE,
  unconfirmed: "创建未确认，标题已保留。请按 Enter 重试。",
  historical: HISTORICAL_ACKNOWLEDGEMENT_MESSAGE,
})[failure];

export function ManuscriptTree({
  plusSlot,
  hidden = false,
  projectId,
  tree,
  changes,
  empty = false,
  selectedChapterId,
  onSelectChapter,
  onChapterPointer,
  createsChapter,
  onVolumeUpdated,
  onRemoveChapter,
  onRemoveVolume,
}: {
  /** The place of the plus symbol in the top row (`TreeTop`). */
  plusSlot?: HTMLElement | null;
  /** The matches of the search are in the place of the tree. The tree keeps its scroll and its closed Volumes. */
  hidden?: boolean;
  projectId: string;
  /** The tree with the change that the Server did not confirm. */
  tree: GetManuscriptTreeResponse;
  changes: TreeChanges;
  /** The tree is in the view of a Project with no Chapter. */
  empty?: boolean;
  selectedChapterId?: string;
  onSelectChapter?: (chapterId: string) => void;
  onChapterPointer?: ((chapterId: string, inside: boolean) => void) | undefined;
  /** Runs at the Enter of a new Chapter, and gives the function that opens it. */
  createsChapter: () => (chapterId: string) => void;
  onVolumeUpdated: () => void;
  onRemoveChapter?: (chapterId: string) => void;
  onRemoveVolume?: (volumeId: string) => void;
}) {
  const [forms, setForms] = useState<readonly CreateForm[]>([]);
  const [plusOpen, setPlusOpen] = useState(false);
  const plus = useRef<HTMLButtonElement>(null);
  // A form stays open while a command waits (#2308). No form opens when the view changes between the Project with no
  // Chapter and the workspace at the end of a command: that view has another tree, so the form would go away.
  const blocked = () => changes.refuses() || tree.volumes.some((volume) => volume.chapters.length > 0) === empty
    || (empty && changes.newRows.some((row) => row.kind === "create-chapter"));
  const [collapsedVolumes, setCollapsedVolumes] = useState<ReadonlySet<string>>(() => new Set());
  const close = (key: string) => { setForms((open) => open.filter((form) => form.key !== key)); };
  /** Opens a form in the place of one that the author did not submit. A form with a failure stays. */
  const open = (place: CreateForm["place"]) => {
    if (blocked()) return;
    setPlusOpen(false);
    setForms((now) => [...now.filter(({ failure }) => failure !== undefined), { key: newCreateKey(), place }]);
    if (place.kind === "create-chapter") {
      setCollapsedVolumes((current) => new Set([...current].filter((id) => id !== place.volumeId)));
    }
  };
  const begin = (volumeId: string, placement?: CreateChapterPlacement) =>
    open({ kind: "create-chapter", volumeId, ...(placement === undefined ? {} : { placement }) });
  const submit = ({ key, place, failure }: CreateForm, typed: string) => {
    close(key);
    const title = typed.trim();
    const opens = createsChapter();
    changes.add({ ...place, target: key, title }, (end) => {
      if (end.kind !== "applied") {
        const failed = { sentence: createSentence(place.kind, end.kind), title: typed, focus: focusIsFree(), lost: end.lost };
        setForms((now) => [...now, { key, place, failure: failed }]);
      } else if (place.kind === "create-chapter") opens(end.id!);
      else onVolumeUpdated();
    }, failure?.title.trim() === title ? failure.lost : undefined);
  };
  const formOf = (form: CreateForm) => <InlineCreateForm key={form.key} place={form.place} projectId={projectId}
    failure={form.failure} refuses={changes.refuses} onSubmit={(title) => { submit(form, title); }}
    onCancel={() => { close(form.key); }} />;
  /** The forms at a Chapter, or at the end of a Volume: also the ones whose Chapter is not there now. */
  const chapterForms = (volume: GetManuscriptTreeResponse["volumes"][number], side?: "before" | "after", chapterId?: string) =>
    forms.filter(({ place }) => {
      if (place.kind !== "create-chapter" || place.volumeId !== volume.volume_id) return false;
      const { placement } = place;
      return side === undefined ? !volume.chapters.some((chapter) => chapter.chapter_id === placement?.chapter_id)
        : placement?.kind === side && placement.chapter_id === chapterId;
    }).map(formOf);
  const lastVolume = tree.volumes.at(-1);
  const rows = new Map(exportRows(tree, changes.newRows, new Map()).map((volume) => [volume.volumeId, volume.chapters]));
  return (
    <>
    {/* The plus symbol stands in the top row, and its menu acts on the state of the tree. */}
    {!plusSlot ? null : createPortal(<>
      <SymbolButton ref={plus} name="新建" data-add-chapter="" aria-haspopup="menu" aria-expanded={plusOpen}
        onClick={() => setPlusOpen(!plusOpen)}><PlusSymbol /></SymbolButton>
      {plusOpen ? <Menu label="新建" marker="data-plus-menu" control={plus} onClose={() => setPlusOpen(false)}
        place={() => {
          const box = plus.current?.getBoundingClientRect();
          return { x: box?.right ?? 0, y: (box?.bottom ?? 0) + 4, flip: (box?.top ?? 0) - 4, width: PLUS_MENU_WIDTH,
            edge: "right", side: "below" };
        }}
        groups={[{ rows: [
          { key: "chapter", label: "创建章", symbol: <ChapterSymbol />, opensField: true, disabled: lastVolume === undefined,
            note: lastVolume === undefined ? "请先创建卷"
              : <><span className="menu-note-cut">{lastVolume.title}</span>末尾</>,
            data: { "data-chapter-placement": "append" },
            onChoose: () => { if (lastVolume !== undefined) begin(lastVolume.volume_id); } },
          { key: "volume", label: "创建卷", symbol: <VolumeSymbol />, opensField: true, data: { "data-create-volume-action": "" },
            onChoose: () => open({ kind: "create-volume" }) },
        ] }]} /> : null}
    </>, plusSlot)}
    <nav aria-label="稿件目录" aria-busy={changes.waits() || undefined} hidden={hidden}>
      <ul className="tree-list soft-edge">
        {tree.volumes.map((volume, volumeIndex) => {
          const expanded = !collapsedVolumes.has(volume.volume_id);
          return (
            <li
              key={volume.volume_id}
              data-volume-id={volume.volume_id}
              data-volume-order={volume.order}
              data-volume-expanded={expanded ? "true" : "false"}
            >
              <div className="volume-row">
              <button
                type="button"
                data-volume-expand={volume.volume_id}
                aria-expanded={expanded}
                aria-label={expanded ? "折叠卷" : "展开卷"}
                onClick={() => {
                  setCollapsedVolumes((current) => {
                    const next = new Set(current);
                    if (next.has(volume.volume_id)) next.delete(volume.volume_id);
                    else next.add(volume.volume_id);
                    return next;
                  });
                }}
              >
                <FoldSymbol />
              </button>
              <TreeItemActions
                  kind="volume"
                  itemId={volume.volume_id}
                  title={volume.title}
                  order={volume.order}
                  above={tree.volumes[volumeIndex - 1]?.volume_id}
                  below={tree.volumes[volumeIndex + 1]?.volume_id}
                  changes={changes}
                  onUpdated={onVolumeUpdated}
                  creationRows={[{ key: "append", label: "创建章", symbol: <ChapterSymbol />, opensField: true,
                    data: { "data-chapter-placement": "append" }, onChoose: () => begin(volume.volume_id) }]}
                  onRemove={onRemoveVolume}
                />
              </div>
              <ul>
                {rows.get(volume.volume_id)?.map((row) => {
                  const index = volume.chapters.findIndex((chapter) => chapter.chapter_id === row.chapterId);
                  const chapter = volume.chapters[index];
                  // The row has no id before the answer, so it has no menu, and a click on it does nothing.
                  if (chapter === undefined) return <li key={row.key} data-new-chapter="">
                    <button type="button" data-chapter-title title={row.title}>{row.title}</button></li>;
                  return <Fragment key={chapter.chapter_id}>
                  {chapterForms(volume, "before", chapter.chapter_id)}
                  <TreeItemActions
                    kind="chapter"
                    itemId={chapter.chapter_id}
                    title={chapter.title}
                    order={chapter.order}
                    above={volume.chapters[index - 1]?.chapter_id}
                    below={volume.chapters[index + 1]?.chapter_id}
                    selectedChapterId={selectedChapterId}
                    onSelectChapter={onSelectChapter}
                    onChapterPointer={onChapterPointer}
                    onRemove={onRemoveChapter}
                    changes={changes}
                    onUpdated={onVolumeUpdated}
                    creationRows={[
                      { key: "before", label: "在上方创建章", symbol: <CreateAboveSymbol />, opensField: true,
                        data: { "data-chapter-placement": "before" },
                        onChoose: () => begin(volume.volume_id, { kind: "before", chapter_id: chapter.chapter_id }) },
                      { key: "after", label: "在下方创建章", symbol: <CreateBelowSymbol />, opensField: true,
                        data: { "data-chapter-placement": "after" },
                        onChoose: () => begin(volume.volume_id, { kind: "after", chapter_id: chapter.chapter_id }) },
                    ]}
                  />
                  {chapterForms(volume, "after", chapter.chapter_id)}
                  </Fragment>;
                })}
                {chapterForms(volume)}
              </ul>
            </li>
          );
        })}
        {changes.newRows.filter((row) => row.kind === "create-volume").map((row) => (
          <li key={row.target} data-new-volume=""><div className="volume-row">
            {/* The expand button does nothing before the answer. */}
            <button type="button" data-volume-expand="" aria-hidden="true" tabIndex={-1}><FoldSymbol /></button>
            <div className="volume-row-actions"><span data-volume-title>{row.title}</span></div>
          </div></li>))}
        {/* Also the form of a Chapter whose Volume another browser deleted. */}
        {forms.filter(({ place }) => place.kind === "create-volume"
          || !tree.volumes.some((volume) => volume.volume_id === place.volumeId)).map(formOf)}
      </ul>
    </nav>
    </>
  );
}
