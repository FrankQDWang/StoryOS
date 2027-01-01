import { Fragment, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";

import type { GetManuscriptTreeResponse, CreateChapterPlacement } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ActFailure, SentRequest } from "./author-queue.ts";
import { chapterTitles, numberOnly, type ShownTitle, storedTitle } from "./chapter-number.ts";
import { InlineCreateForm } from "./inline-create-form.tsx";
import { Menu } from "./menu.tsx";
import { SymbolButton } from "./symbol-button.tsx";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "./historical-acknowledgement.ts";
import { uuidV7 } from "./client-identity.ts";
import { type CreateAct, kindOf, type Place } from "./tree-acts.ts";
import type { ArrivingChapter } from "./arriving-chapter.tsx";
import { ChapterDragLayer, useChapterDrag } from "./chapter-drag.tsx";
import { TreeItemActions } from "./tree-item-actions.tsx";
import { sendItemAct, type TreeItemActs, type TreeItemMemory } from "./tree-item-acts.ts";
import { LastDelete, RecentlyDeleted } from "./recently-deleted.tsx";
import { focusIsFree, TREE_CHANGED_SENTENCE, type TreeChanges } from "./tree-change.ts";
import {
  ChapterSymbol, CreateAboveSymbol, CreateBelowSymbol, FoldSymbol, PlusSymbol, VolumeSymbol,
} from "./ui-symbols.tsx";

const PLUS_MENU_WIDTH = 232;

/** A form of a new Chapter or Volume. */
interface CreateForm {
  key: string;
  place: { kind: "create-chapter"; volumeId: string; placement?: CreateChapterPlacement } | { kind: "create-volume" };
  /**
   * A create that failed: its sentence, the typed title, and the act with its request when it got no answer. It has no
   * sentence when only its neighbour failed.
   */
  failure?: { sentence: string | undefined; title: string; focus: boolean; again: { act: CreateAct; lost: SentRequest } | undefined };
}
export const CREATE_UNCONFIRMED_SENTENCE = "创建未确认，标题已保留。请按 Enter 重试。";
const createSentence = (kind: CreateForm["place"]["kind"], failure: ActFailure): string => ({
  refused: kind === "create-chapter" ? "无法在此位置创建章，请检查目录。" : "无法创建卷，请检查标题。",
  conflicted: kind === "create-chapter" ? "目录已改变，请取消后重新选择位置。" : TREE_CHANGED_SENTENCE,
  unconfirmed: CREATE_UNCONFIRMED_SENTENCE,
  historical: HISTORICAL_ACKNOWLEDGEMENT_MESSAGE,
})[failure];

type Volume = GetManuscriptTreeResponse["volumes"][number];

/** The number of a new Chapter at `place`. Its form stands at the end of the Volume when its neighbour is not there. */
function numberAt({ volumes }: GetManuscriptTreeResponse, titles: ReadonlyMap<string, ShownTitle>, place: CreateForm["place"]) {
  if (place.kind === "create-volume") return undefined;
  const { volumeId, placement } = place;
  const to = volumes.findIndex((volume) => volume.volume_id === volumeId) + 1 || volumes.length;
  const ids = volumes.slice(0, to).flatMap((volume) => volume.chapters.map((chapter) => chapter.chapter_id));
  const beside = ids.indexOf(placement?.chapter_id ?? "");
  const before = beside < 0 ? ids : ids.slice(0, beside + (placement?.kind === "after" ? 1 : 0));
  return before.filter((id) => titles.get(id)?.number !== undefined).length + 1;
}

export function ManuscriptTree({
  plusSlot,
  projectId,
  tree,
  changes,
  memory,
  empty = false,
  selectedChapterId,
  titleChapterId,
  onSelectChapter,
  onChapterPointer,
  onVolumeUpdated,
  focusText,
  onRemoveChapter,
  onRemoveVolume,
  arriving,
}: {
  /** The place of the plus symbol in the top row (`TreeTop`). */
  plusSlot?: HTMLElement | null;
  projectId: string;
  /** The tree with the change that the Server did not confirm. */
  tree: GetManuscriptTreeResponse;
  changes: TreeChanges;
  /** What the rows and the title above the text keep of their acts. */
  memory: TreeItemMemory;
  /** The tree is in the view of a Project with no Chapter. */
  empty?: boolean;
  selectedChapterId?: string | undefined;
  /** The Chapter whose title shows above the text. */
  titleChapterId?: string | undefined;
  /** `toField`: a new Chapter shows with no focus, because the author went from its title to another control. */
  onSelectChapter: (chapterId: string, toField?: boolean) => void;
  onChapterPointer?: ((chapterId: string, inside: boolean) => void) | undefined;
  onVolumeUpdated: () => void;
  /** Gives the focus to the text after a rename. */
  focusText?: () => void;
  onRemoveChapter?: (chapterId: string) => void;
  onRemoveVolume?: (volumeId: string) => void;
  /** The Arriving Chapter that shows. */
  arriving?: Pick<ArrivingChapter, "chapterId" | "hasInput" | "controls"> | undefined;
}) {
  const titles = chapterTitles(tree);
  const arrivingRef = useRef(arriving);
  arrivingRef.current = arriving;
  const [forms, setForms] = useState<readonly CreateForm[]>([]);
  const [plusOpen, setPlusOpen] = useState(false);
  const plus = useRef<HTMLButtonElement>(null);
  const nav = useRef<HTMLElement>(null);
  // A form stays open while a command waits (#2308). No form opens when the view changes between the Project with no
  // Chapter and the workspace at the end of a command: that view has another tree, so the form would go away.
  const blocked = () => changes.refuses() || tree.volumes.some((volume) => volume.chapters.length > 0) === empty
    || (empty && changes.creates().some(({ kind }) => kind === "create-chapter"));
  // Each closed Volume with the ids of its Chapters.
  const [closed, setClosed] = useState<ReadonlyMap<string, ReadonlySet<string>>>(() => new Map());
  const expand = (volumeId: string) => { setClosed((now) => new Map([...now].filter(([id]) => id !== volumeId))); };
  const collapse = ({ volume_id: id, chapters }: Volume) => {
    setClosed((now) => new Map(now).set(id, new Set(chapters.map((chapter) => chapter.chapter_id))));
  };
  // A Chapter that comes into a closed Volume opens it. One that left it opens it when it comes back.
  for (const volume of tree.volumes) {
    const had = closed.get(volume.volume_id);
    if (had === undefined) continue;
    if (volume.chapters.some((chapter) => !had.has(chapter.chapter_id))) expand(volume.volume_id);
    else if (volume.chapters.length < had.size) collapse(volume);
  }
  const acts: TreeItemActs = { changes, memory, onUpdated: onVolumeUpdated };
  const list = useRef<HTMLUListElement>(null);
  const { now: dragged, ...drag } = useChapterDrag(list, { tree, off: changes.refuses,
    onDrop: (act) => { sendItemAct(acts, act); }, focusText });
  const close = (key: string) => { setForms((open) => open.filter((form) => form.key !== key)); };
  /** Opens a form in the place of one that the author did not submit. A form with a failure stays. */
  const open = (place: CreateForm["place"]) => {
    if (blocked()) return;
    setPlusOpen(false);
    setForms((now) => [...now.filter(({ failure }) => failure !== undefined), { key: uuidV7(), place }]);
    if (place.kind === "create-chapter") expand(place.volumeId);
  };
  const begin = (volumeId: string, placement?: CreateChapterPlacement) =>
    open({ kind: "create-chapter", volumeId, ...(placement === undefined ? {} : { placement }) });
  const submit = ({ key, place, failure }: CreateForm, typed: string, toField: boolean) => {
    close(key);
    const number = numberAt(tree, titles, place);
    const title = typed.trim() || (number === undefined ? "" : numberOnly(number));
    // Another title is another create: the Server can still apply the first one.
    const again = failure?.title.trim() === typed.trim() ? failure.again : undefined;
    const act: CreateAct = again?.act ?? (place.kind === "create-volume" ? { ...place, target: uuidV7(), title }
      : { ...place, target: uuidV7(), firstBlockId: uuidV7(), title });
    const added = changes.add(act, (end) => {
      if (end.kind === "applied") onVolumeUpdated();
      else if ("treeRead" in end) {
        // The editor of the new Chapter goes away. With no letter in it, the author goes on in the form.
        const shown = arrivingRef.current;
        const focus = focusIsFree() || shown?.chapterId === act.target && shown.controls.current?.caret?.()?.focused === true && !shown.hasInput();
        const failed = { sentence: createSentence(place.kind, end.kind), title: typed, focus,
          again: end.lost && { act, lost: end.lost } };
        setForms((now) => [...now, { key, place, failure: failed }]);
      } else if (end.kind === "dropped" && place.kind === "create-chapter") {
        // Its neighbour is not there, so the form goes to the end of the Volume.
        const failed = { sentence: undefined, title: typed, focus: false, again: undefined };
        setForms((now) => [...now, { key, place: { kind: place.kind, volumeId: place.volumeId }, failure: failed }]);
      }
    }, again?.lost);
    if (added && place.kind === "create-chapter") onSelectChapter(act.target, toField);
  };
  // A later tree read can show the item of a create with no answer. A form with no sentence goes with its Volume.
  const ends = ({ place, failure }: CreateForm) => failure !== undefined && (failure.again !== undefined
    ? kindOf(failure.again.act).done(tree, failure.again.act) : failure.sentence === undefined
      && place.kind === "create-chapter" && !tree.volumes.some((volume) => volume.volume_id === place.volumeId));
  if (forms.some(ends)) setForms(forms.filter((form) => !ends(form)));
  const formOf = (form: CreateForm) => <InlineCreateForm key={form.key} place={form.place} projectId={projectId}
    number={numberAt(tree, titles, form.place)} failure={form.failure} refuses={changes.refuses} onSubmit={(title, toField) => { submit(form, title, toField); }}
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
  /** The button of a restore goes away at its press, so the row of the item takes the focus. */
  const restore = (place: Place, options?: FocusOptions) => {
    flushSync(() => { changes.add({ kind: "restore", ...place }, () => {}); });
    nav.current?.querySelector<HTMLElement>(place.item === "chapter" ? `button[data-chapter-id="${place.target}"]`
      : `[data-volume-expand="${place.target}"]`)?.focus(options);
  };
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
    <nav ref={nav} aria-label="稿件目录" aria-busy={changes.waits() || undefined}>
      <ul ref={list} className="tree-list soft-edge" onPointerDown={drag.onPointerDown}>
        {tree.volumes.map((volume, volumeIndex) => {
          const expanded = !closed.has(volume.volume_id) || dragged?.opened.includes(volume.volume_id) === true;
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
                  if (expanded) collapse(volume);
                  else expand(volume.volume_id);
                }}
              >
                <FoldSymbol />
              </button>
              <TreeItemActions
                  kind="volume"
                  itemId={volume.volume_id}
                  title={storedTitle(volume.title)}
                  order={volume.order}
                  beside={{ above: tree.volumes[volumeIndex - 1]?.volume_id, below: tree.volumes[volumeIndex + 1]?.volume_id }}
                  acts={acts} focusText={focusText}
                  creationRows={[{ key: "append", label: "创建章", symbol: <ChapterSymbol />, opensField: true,
                    data: { "data-chapter-placement": "append" }, onChoose: () => begin(volume.volume_id) }]}
                  onRemove={onRemoveVolume}
                />
              </div>
              <ul>
                {volume.chapters.map((chapter) => <Fragment key={chapter.chapter_id}>
                  {chapterForms(volume, "before", chapter.chapter_id)}
                  <TreeItemActions
                    kind="chapter"
                    itemId={chapter.chapter_id}
                    title={titles.get(chapter.chapter_id)!}
                    order={chapter.order}
                    selectedChapterId={selectedChapterId}
                    onSelectChapter={onSelectChapter}
                    onChapterPointer={onChapterPointer}
                    onRemove={onRemoveChapter}
                    acts={acts} focusText={focusText}
                    shownAbove={chapter.chapter_id === titleChapterId}
                    dragged={chapter.chapter_id === dragged?.chapterId}
                    otherVolumes={tree.volumes.filter((each) => each !== volume)}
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
                  </Fragment>)}
                {chapterForms(volume)}
              </ul>
            </li>
          );
        })}
        {/* Also the form of a Chapter whose Volume another browser deleted. */}
        {forms.filter(({ place }) => place.kind === "create-volume"
          || !tree.volumes.some((volume) => volume.volume_id === place.volumeId)).map(formOf)}
        {/* The tree does not scroll, so the next 恢复 stays under the pointer. */}
        <RecentlyDeleted chapters={tree.deleted?.chapters ?? []}
          onRestore={(target) => { restore({ item: "chapter", target }, { preventScroll: true }); }} />
      </ul>
      <ChapterDragLayer drag={drag} />
    </nav>
    <LastDelete tree={tree} last={changes.lastDelete} onUndo={restore} />
    </>
  );
}
