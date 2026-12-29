import { useLayoutEffect, useRef, useState } from "react";

import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "./historical-acknowledgement.ts";
import { Menu, placeOf, type MenuOpening, type MenuRow } from "./menu.tsx";
import { SymbolButton } from "./symbol-button.tsx";
import { givesKeyToComposition } from "./composing.ts";
import { DeleteSymbol, MoreSymbol, MoveDownSymbol, MoveToVolumeSymbol, MoveUpSymbol, RenameSymbol } from "./ui-symbols.tsx";
import type { ActFailure, SentRequest } from "./author-queue.ts";
import type { AuthorAct, Tree } from "./tree-acts.ts";
import { useTitleField } from "./title-field-focus.ts";
import { focusIsFree, leftField, TREE_CHANGED_SENTENCE, type TreeChanges } from "./tree-change.ts";

const MENU_WIDTH = 172;

/** The texts and the menu attribute of each kind of tree item. */
const TREE_ITEM = {
  chapter: {
    titleLabel: "章标题", menuLabel: "章菜单", menuAttribute: "data-chapter-menu", noun: "章节",
    deleteLabel: "删除章节", confirmLabel: "确认删除此章节？",
  },
  volume: {
    titleLabel: "卷标题", menuLabel: "卷菜单", menuAttribute: "data-create-chapter-menu", noun: "卷",
    deleteLabel: "删除卷", confirmLabel: "确认删除此卷？",
  },
} as const;

/** A failed act of an item. A failed rename gives the typed text back to the form (ADR 0123). */
interface ItemFailure { sentence: string; title?: string; focus: boolean; lost?: SentRequest | undefined }
/**
 * What the tree keeps for each item, by its id, because a move to another Volume makes the row again: the failure that
 * shows, the last act of each kind, and the item whose ⋯ had the focus when its row went.
 */
export interface TreeItemMemory {
  failures: ReadonlyMap<string, ItemFailure>;
  fail: (itemId: string, failure: ItemFailure | undefined) => void;
  /** A later act of a kind that ends with no sentence makes the sentence of an earlier one false. */
  last: Map<string, object>;
  focused: { current: string | undefined };
}

export function useTreeItemMemory(): TreeItemMemory {
  const [failures, setFailures] = useState<TreeItemMemory["failures"]>(new Map());
  const [last] = useState(() => new Map<string, object>());
  const focused = useRef<string>(undefined);
  return { failures, last, focused, fail: (itemId, failure) => {
    setFailures((now) => {
      if (failure === undefined && !now.has(itemId)) return now;
      const next = new Map(now);
      if (failure === undefined) next.delete(itemId);
      else next.set(itemId, failure);
      return next;
    });
  } };
}

const failureSentence = (act: "rename" | "move", noun: string, failure: ActFailure): string => ({
  refused: act === "move" ? `无法移动${noun}。` : `无法重命名${noun}。`,
  conflicted: TREE_CHANGED_SENTENCE,
  unconfirmed: act === "move" ? "移动未确认。请重试。" : "重命名未确认，标题已保留。请按 Enter 重试。",
  historical: HISTORICAL_ACKNOWLEDGEMENT_MESSAGE,
})[failure];

/** The rename, move, and delete-confirm actions of one Chapter or one Volume of the manuscript tree. */
export function TreeItemActions({
  kind,
  itemId,
  title,
  order,
  above,
  below,
  selectedChapterId,
  onSelectChapter,
  onChapterPointer,
  onRemove,
  changes,
  onUpdated,
  focusText,
  creationRows,
  otherVolumes,
  onMoveToVolume,
  memory,
}: {
  kind: "chapter" | "volume";
  itemId: string;
  title: string;
  order: string;
  /** The items beside this one in its list. */
  above: string | undefined;
  below: string | undefined;
  /** Only a Chapter can be selected. */
  selectedChapterId?: string | undefined;
  onSelectChapter?: ((chapterId: string) => void) | undefined;
  /** The pointer came onto (`inside`) or left the button of a Chapter. */
  onChapterPointer?: ((chapterId: string, inside: boolean) => void) | undefined;
  onRemove?: ((itemId: string) => void) | undefined;
  changes: TreeChanges;
  /** Runs after an applied answer. It reads the tree. */
  onUpdated: () => void;
  /** Gives the focus to the text after the rename. */
  focusText?: (() => void) | undefined;
  /** The rows of the first group of the menu, which create a Chapter. */
  creationRows: readonly MenuRow[];
  /** The Volumes that a Chapter can go to, in the order of the tree. A Volume has none. */
  otherVolumes?: Tree["volumes"] | undefined;
  /** Runs at the press of a move to the Volume. */
  onMoveToVolume?: ((volumeId: string) => void) | undefined;
  memory: TreeItemMemory;
}) {
  const text = TREE_ITEM[kind];
  const data = (name: string, value = itemId): Record<`data-${string}`, string> => ({ [`data-${name}`]: value });
  const failure = memory.failures.get(itemId);
  const setFailure = (next?: ItemFailure) => { memory.fail(itemId, next); };
  const [renames, setRenames] = useState(false);
  const editing = renames || failure?.title !== undefined;
  const field = useTitleField(editing, focusText);
  const [menu, setMenu] = useState<MenuOpening>();
  const control = useRef<HTMLButtonElement>(null);
  const openMenu = (event: React.MouseEvent) => {
    event.preventDefault(); event.stopPropagation();
    if (event.type !== "contextmenu" && menu !== undefined) { setMenu(undefined); return; }
    setMenu(event.type === "contextmenu" ? { x: event.clientX, y: event.clientY, flip: event.clientY } : "control");
  };
  // The row of a Chapter that goes to another Volume is a new one, and the ⋯ keeps the focus.
  const { focused } = memory;
  useLayoutEffect(() => {
    const more = control.current;
    if (focused.current === itemId && focusIsFree()) more?.focus();
    focused.current = undefined;
    return () => { if (document.activeElement === more) focused.current = itemId; };
  }, [focused, itemId]);
  const [pendingRemoval, setPendingRemoval] = useState(false);
  const closeForm = () => { setFailure(undefined); setRenames(false); setMenu(undefined); };
  const send = (act: Extract<AuthorAct, { kind: "rename" | "move" | "move-to-volume" }>, typed?: string) => {
    const own = {};
    const kindOfAct = act.kind === "rename" ? "rename" : "move";
    const slot = `${kindOfAct} ${itemId}`;
    // An Enter with the same title sends the same request again, so the page gets the Author Action of a lost answer.
    const lost = act.kind === "rename" && failure?.title?.trim() === act.after ? failure.lost : undefined;
    const added = changes.add(act, (end) => {
      if (end.kind === "applied") onUpdated();
      else if ("treeRead" in end && memory.last.get(slot) === own) {
        setFailure({ sentence: failureSentence(kindOfAct, text.noun, end.kind), focus: focusIsFree(), lost: end.lost,
          ...typed === undefined ? {} : { title: typed } });
      }
    }, lost);
    if (added) memory.last.set(slot, own);
    return added;
  };
  const submitTitle = (typed: string, byKey = false) => {
    const after = typed.trim();
    if (!after || changes.refuses()) return;
    if (byKey) field.closesByKey();
    closeForm();
    send({ kind: "rename", item: kind, target: itemId, before: title, after }, typed);
  };
  const move = (side: "before" | "after", of: string) => {
    if (changes.refuses()) return;
    closeForm();
    send({ kind: "move", item: kind, target: itemId, side, of });
  };
  const moveToVolume = (volumeId: string) => {
    if (changes.refuses()) return;
    closeForm();
    if (send({ kind: "move-to-volume", target: itemId, volumeId })) onMoveToVolume?.(volumeId);
  };
  const content = <>
    {editing ? (
      <form
        {...data(`rename-${kind}`)}
        onSubmit={(event) => {
          event.preventDefault();
          submitTitle(String(new FormData(event.currentTarget).get(`${kind}-title`) ?? ""), true);
        }}
      >
        <label>
          <input autoFocus={failure?.focus ?? true} name={`${kind}-title`} aria-label={text.titleLabel} required
            maxLength={1024} defaultValue={failure?.title ?? title}
            onFocus={failure?.title === undefined ? field.selectsTitle : undefined}
            onBlur={(event) => { if (leftField(event.currentTarget)) submitTitle(event.currentTarget.value); }}
            onKeyDown={(event) => {
              if (givesKeyToComposition(event)) return;
              if (event.key === "Escape") { field.closesByKey(); setRenames(false); setFailure(undefined); }
            }} />
        </label>
      </form>
    ) : kind === "volume" ? <span {...data(`${kind}-title`, "")} title={title}>{title}</span> : (
      <button type="button" data-chapter-id={itemId} data-chapter-title title={title}
        aria-current={itemId === selectedChapterId} onClick={() => onSelectChapter?.(itemId)}
        onPointerEnter={() => onChapterPointer?.(itemId, true)}
        onPointerLeave={() => onChapterPointer?.(itemId, false)}>{title}</button>
    )}
    <SymbolButton ref={control} {...{ [text.menuAttribute]: itemId }} name={text.menuLabel}
      aria-haspopup="menu" aria-expanded={menu !== undefined} onClick={openMenu}><MoreSymbol /></SymbolButton>
    {menu === undefined ? null : <Menu label={text.menuLabel} marker="data-tree-item-menu" control={control}
      onClose={() => setMenu(undefined)}
      place={() => ({ ...placeOf(menu, control.current), width: MENU_WIDTH, edge: "left", side: "below" })}
      atPointer={menu !== "control"}
      groups={[
        { rows: creationRows },
        { rows: [
          { key: "rename", label: "重命名", symbol: <RenameSymbol />, opensField: true, data: data(`begin-rename-${kind}`),
            onChoose: () => { setFailure(undefined); setRenames(true); } },
          { key: "up", label: "上移", symbol: <MoveUpSymbol />, disabled: above === undefined, data: data(`${kind}-move`, "up"),
            onChoose: () => move("before", above!) },
          { key: "down", label: "下移", symbol: <MoveDownSymbol />, disabled: below === undefined,
            data: data(`${kind}-move`, "down"), onChoose: () => move("after", below!) },
          ...otherVolumes === undefined ? [] : [{ key: "volume", label: "移到其他卷", symbol: <MoveToVolumeSymbol />,
            disabled: otherVolumes.length === 0, data: data("chapter-move", "volume"), onChoose: () => {},
            card: { heading: "移到", rows: otherVolumes.map((volume) => ({ key: volume.volume_id, label: volume.title,
              count: volume.chapters.length === 0 ? "还没有章" : `${volume.chapters.length} 章`,
              data: { "data-move-to-volume": volume.volume_id }, onChoose: () => moveToVolume(volume.volume_id) })) } }],
        ] },
      ]}
      deletes={onRemove === undefined ? undefined : { key: "delete", label: text.deleteLabel, symbol: <DeleteSymbol />,
        data: data(`delete-${kind}`), onChoose: () => setPendingRemoval(true) }} />}
    {failure === undefined ? null : <p {...data(`rename-${kind}-error`, "")}>{failure.sentence}</p>}
    {onRemove !== undefined ? (
      pendingRemoval ? (
        <>
          <button
            type="button"
            {...data(`confirm-delete-${kind}`)}
            onClick={() => {
              setPendingRemoval(false);
              onRemove(itemId);
            }}
          >
            {text.confirmLabel}
          </button>
          <button
            type="button"
            {...data(`cancel-delete-${kind}`)}
            onClick={() => setPendingRemoval(false)}
          >
            取消
          </button>
        </>
      ) : null
    ) : null}
  </>;
  return kind === "chapter"
    ? <li data-chapter-id={itemId} data-chapter-order={order} data-menu-open={menu === undefined ? undefined : ""}
      onContextMenu={openMenu}>{content}</li>
    : <div className="volume-row-actions" data-menu-open={menu === undefined ? undefined : ""}
      onContextMenu={openMenu}>{content}</div>;
}
