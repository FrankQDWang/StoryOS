import { useLayoutEffect, useRef, useState } from "react";

import type { ShownTitle } from "./chapter-number.ts";
import { useItemRename } from "./item-rename.tsx";
import { Menu, placeOf, type MenuOpening, type MenuRow } from "./menu.tsx";
import { SymbolButton } from "./symbol-button.tsx";
import { DeleteSymbol, MoreSymbol, MoveDownSymbol, MoveToVolumeSymbol, MoveUpSymbol, RenameSymbol } from "./ui-symbols.tsx";
import type { Tree } from "./tree-acts.ts";
import { focusIsFree } from "./tree-change.ts";
import { type ItemAct, sendItemAct, sentenceOf, type TreeItemActs } from "./tree-item-acts.ts";
import { TreeSentence } from "./tree-sentence.tsx";

const MENU_WIDTH = 172;

/** The texts and the menu attribute of each kind of tree item. */
const TREE_ITEM = {
  chapter: {
    menuLabel: "章菜单", menuAttribute: "data-chapter-menu",
    deleteLabel: "删除章节", confirmLabel: "确认删除此章节？",
  },
  volume: {
    menuLabel: "卷菜单", menuAttribute: "data-create-chapter-menu",
    deleteLabel: "删除卷", confirmLabel: "确认删除此卷？",
  },
} as const;

/** The rename, move, and delete-confirm actions of one Chapter or one Volume of the manuscript tree. */
export function TreeItemActions({
  kind,
  itemId,
  title,
  order,
  beside,
  selectedChapterId,
  onSelectChapter,
  onChapterPointer,
  onRemove,
  acts,
  focusText,
  shownAbove,
  dragged,
  creationRows,
  otherVolumes,
}: {
  kind: "chapter" | "volume";
  itemId: string;
  title: ShownTitle;
  order: string;
  /** The Volumes beside this one. The author drags a Chapter. */
  beside?: { above: string | undefined; below: string | undefined };
  /** Only a Chapter can be selected. */
  selectedChapterId?: string | undefined;
  onSelectChapter?: ((chapterId: string) => void) | undefined;
  /** The pointer came onto (`inside`) or left the button of a Chapter. */
  onChapterPointer?: ((chapterId: string, inside: boolean) => void) | undefined;
  onRemove?: ((itemId: string) => void) | undefined;
  acts: TreeItemActs;
  /** Gives the focus to the text after the rename. */
  focusText?: (() => void) | undefined;
  /** The title above the text is the one of this Chapter. */
  shownAbove?: boolean;
  /** The author drags this Chapter, and its row is the place that it comes from. */
  dragged?: boolean;
  /** The rows of the first group of the menu, which create a Chapter. */
  creationRows: readonly MenuRow[];
  /** The Volumes that a Chapter can go to, in the order of the tree. A Volume has none. */
  otherVolumes?: Tree["volumes"] | undefined;
}) {
  const text = TREE_ITEM[kind];
  const data = (name: string, value = itemId): Record<`data-${string}`, string> => ({ [`data-${name}`]: value });
  const { changes, memory } = acts;
  const rename = useItemRename({ item: kind, target: itemId, title, acts, focusText, shownAbove });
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
  const send = (act: ItemAct) => {
    if (changes.refuses()) return;
    rename.leaves();
    sendItemAct(acts, act);
  };
  const move = (side: "before" | "after", of: string) => { send({ kind: "move", item: kind, target: itemId, side, of }); };
  const content = <>
    {rename.editing ? rename.form : kind === "volume" ? <span {...data(`${kind}-title`, "")} title={title.shown}>{title.shown}</span> : (
      <button type="button" data-chapter-id={itemId} data-chapter-title title={title.shown}
        aria-current={itemId === selectedChapterId} onClick={() => onSelectChapter?.(itemId)}
        onPointerEnter={() => onChapterPointer?.(itemId, true)}
        onPointerLeave={() => onChapterPointer?.(itemId, false)}>{title.shown}</button>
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
            onChoose: rename.begin },
          ...beside === undefined ? [] : [
            { key: "up", label: "上移", symbol: <MoveUpSymbol />, disabled: beside.above === undefined, data: data("volume-move", "up"),
              onChoose: () => move("before", beside.above!) },
            { key: "down", label: "下移", symbol: <MoveDownSymbol />, disabled: beside.below === undefined, data: data("volume-move", "down"),
              onChoose: () => move("after", beside.below!) },
          ],
          ...otherVolumes === undefined ? [] : [{ key: "volume", label: "移到其他卷", symbol: <MoveToVolumeSymbol />,
            disabled: otherVolumes.length === 0, data: data("chapter-move", "volume"), onChoose: () => {},
            card: { heading: "移到", rows: otherVolumes.map((volume) => ({ key: volume.volume_id, label: volume.title,
              count: volume.chapters.length === 0 ? "还没有章" : `${volume.chapters.length} 章`,
              data: { "data-move-to-volume": volume.volume_id }, onChoose: () => send({ kind: "move-to-volume", target: itemId, volumeId: volume.volume_id }) })) } }],
        ] },
      ]}
      deletes={onRemove === undefined ? undefined : { key: "delete", label: text.deleteLabel, symbol: <DeleteSymbol />,
        data: data(`delete-${kind}`), onChoose: () => setPendingRemoval(true) }} />}
    {rename.failure === undefined ? null : <TreeSentence {...data(`rename-${kind}-error`, "")}>{sentenceOf(rename.failure)}</TreeSentence>}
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
    ? <li data-chapter-id={itemId} data-chapter-order={order} data-dragged={dragged === true ? "" : undefined} data-menu-open={menu === undefined ? undefined : ""}
      onContextMenu={openMenu}>{content}</li>
    : <div className="volume-row-actions" data-menu-open={menu === undefined ? undefined : ""}
      onContextMenu={openMenu}>{content}</div>;
}
