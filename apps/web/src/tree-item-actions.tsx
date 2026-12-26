import { useRef, useState } from "react";

import {
  HISTORICAL_ACKNOWLEDGEMENT_MESSAGE,
  historicalAcknowledgementUnavailable,
} from "./historical-acknowledgement.ts";
import { Menu, placeOf, type MenuOpening, type MenuRow } from "./menu.tsx";
import { SymbolButton } from "./symbol-button.tsx";
import { givesKeyToComposition } from "./composing.ts";
import { DeleteSymbol, MoreSymbol, MoveDownSymbol, MoveUpSymbol, RenameSymbol } from "./ui-symbols.tsx";
import type { ActFailure } from "./author-queue.ts";
import { updateOwnedChapter } from "./update-chapter.ts";
import { updateOwnedVolume } from "./update-volume.ts";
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

const UNCONFIRMED_RENAME_SENTENCE = "重命名未确认，标题已保留。请按 Enter 重试。";
const CHAPTER_RENAME_SENTENCES: Readonly<Record<ActFailure, string>> = {
  refused: "无法重命名章节。",
  conflicted: TREE_CHANGED_SENTENCE,
  unconfirmed: UNCONFIRMED_RENAME_SENTENCE,
  historical: HISTORICAL_ACKNOWLEDGEMENT_MESSAGE,
};

/** The rename, move, and delete-confirm actions of one Chapter or one Volume of the manuscript tree. */
export function TreeItemActions({
  kind,
  projectId,
  itemId,
  title,
  order,
  itemCount,
  expectedTreeRevision,
  selectedChapterId,
  onSelectChapter,
  onChapterPointer,
  onRemove,
  baseUrl,
  fetchImpl,
  cryptoImpl,
  changes,
  onUpdated,
  creationRows,
}: {
  kind: "chapter" | "volume";
  projectId: string;
  itemId: string;
  title: string;
  order: string;
  /** The number of items in the list of this item. */
  itemCount: number;
  expectedTreeRevision: string;
  /** Only a Chapter can be selected. */
  selectedChapterId?: string | undefined;
  onSelectChapter?: ((chapterId: string) => void) | undefined;
  /** The pointer came onto (`inside`) or left the button of a Chapter. */
  onChapterPointer?: ((chapterId: string, inside: boolean) => void) | undefined;
  onRemove?: ((itemId: string) => void) | undefined;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  changes: TreeChanges;
  /** Runs after an applied answer. It reads the tree. */
  onUpdated: () => void;
  /** The rows of the first group of the menu, which create a Chapter. */
  creationRows: readonly MenuRow[];
}) {
  const text = TREE_ITEM[kind];
  const data = (name: string, value = itemId): Record<`data-${string}`, string> => ({ [`data-${name}`]: value });
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<MenuOpening>();
  const control = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const openMenu = (event: React.MouseEvent) => {
    event.preventDefault(); event.stopPropagation();
    if (event.type !== "contextmenu" && menu !== undefined) { setMenu(undefined); return; }
    setMenu(event.type === "contextmenu" ? { x: event.clientX, y: event.clientY, flip: event.clientY } : "control");
  };
  const [pendingRemoval, setPendingRemoval] = useState(false);
  // A failed rename gives the typed text back to the form (ADR 0123).
  const [failure, setFailure] = useState<{ sentence: string; title?: string; focus: boolean }>();
  // The last rename of this Chapter. A later one that ends with no sentence makes the sentence of an earlier one false.
  const lastRename = useRef({});
  const currentOrder = Number(order);
  const canMove = Number.isInteger(currentOrder) && currentOrder >= 1;
  const closeForm = () => { setFailure(undefined); setEditing(false); setMenu(undefined); };
  const failRename = (sentence: string, typed: string) => {
    setFailure({ sentence, title: typed, focus: focusIsFree() });
    setEditing(true);
  };
  const submitTitle = (typed: string) => {
    if (kind === "volume") { submitUpdate(typed, order); return; }
    const after = typed.trim();
    if (!after || changes.refuses()) return;
    closeForm();
    const own = {};
    if (changes.renameChapter({ target: itemId, before: title, after }, (end) => {
      if (end.kind === "applied") onUpdated();
      else if (lastRename.current === own) failRename(CHAPTER_RENAME_SENTENCES[end.kind], typed);
    })) lastRename.current = own;
  };
  // While another change of the tree waits, a move or the rename of a Volume sends nothing and the form stays open.
  const submitUpdate = (typed: string, nextOrder: string) => {
    const nextTitle = typed.trim();
    if (pending.current || !nextTitle) return;
    const move = nextOrder !== order;
    const change = changes.begin(move ? { kind: "move", item: kind, id: itemId, order: nextOrder }
      : { kind: "rename", item: "volume", id: itemId, title: nextTitle });
    if (change === undefined) return;
    pending.current = true;
    closeForm();
    const fail = (sentence: string) => {
      change.end();
      if (move) setFailure({ sentence, focus: focusIsFree() });
      else failRename(sentence, typed);
    };
    const update = { baseUrl, fetchImpl, cryptoImpl, projectId, title: nextTitle, order: nextOrder,
      expectedTreeRevision };
    void change.send<Awaited<ReturnType<typeof updateOwnedChapter | typeof updateOwnedVolume>>>(() => kind === "chapter"
      ? updateOwnedChapter({ ...update, chapterId: itemId })
      : updateOwnedVolume({ ...update, volumeId: itemId })
    ).then((updated) => {
      if (updated.effect.kind === "authoritative_applied" || updated.effect.kind === "no_effect") {
        change.applied(undefined, updated.receipt.author_action_sequence);
        onUpdated();
      } else if (updated.effect.kind === "conflicted") fail(TREE_CHANGED_SENTENCE);
      else fail(move ? `无法移动${text.noun}。` : "无法重命名卷。");
    }).catch((error: unknown) => {
      fail(historicalAcknowledgementUnavailable(error) ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE
        : move ? "移动未确认。请重试。" : UNCONFIRMED_RENAME_SENTENCE);
    }).finally(() => { pending.current = false; });
  };
  const content = <>
    {editing ? (
      <form
        {...data(`rename-${kind}`)}
        onSubmit={(event) => {
          event.preventDefault();
          submitTitle(String(new FormData(event.currentTarget).get(`${kind}-title`) ?? ""));
        }}
      >
        <label>
          <input autoFocus={failure?.focus ?? true} name={`${kind}-title`} aria-label={text.titleLabel} required
            maxLength={1024} defaultValue={failure?.title ?? title}
            onBlur={(event) => { if (leftField(event.currentTarget)) submitTitle(event.currentTarget.value); }}
            onKeyDown={(event) => {
              if (givesKeyToComposition(event)) return;
              if (event.key === "Escape" && !pending.current) { setEditing(false); setFailure(undefined); }
            }} />
        </label>
      </form>
    ) : kind === "volume" || onSelectChapter === undefined ? <span {...data(`${kind}-title`, "")} title={title}>{title}</span> : (
      <button type="button" data-chapter-id={itemId} data-chapter-title title={title}
        aria-current={itemId === selectedChapterId} onClick={() => onSelectChapter(itemId)}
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
            onChoose: () => { setFailure(undefined); setEditing(true); } },
          { key: "up", label: "上移", symbol: <MoveUpSymbol />, disabled: !canMove || currentOrder <= 1, data: data(`${kind}-move`, "up"),
            onChoose: () => submitUpdate(title, String(currentOrder - 1)) },
          { key: "down", label: "下移", symbol: <MoveDownSymbol />, disabled: !canMove || currentOrder >= itemCount,
            data: data(`${kind}-move`, "down"), onChoose: () => submitUpdate(title, String(currentOrder + 1)) },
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
