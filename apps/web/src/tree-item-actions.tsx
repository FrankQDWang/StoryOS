import { useRef, useState, type ReactNode } from "react";

import {
  HISTORICAL_ACKNOWLEDGEMENT_MESSAGE,
  historicalAcknowledgementUnavailable,
} from "./historical-acknowledgement.ts";
import { ChapterCreationMenu } from "./chapter-creation-menu.tsx";
import { updateOwnedChapter } from "./update-chapter.ts";
import { updateOwnedVolume } from "./update-volume.ts";
import { focusIsFree, TREE_CHANGED_SENTENCE, type TreeChanges } from "./tree-change.ts";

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
  creationActions,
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
  creationActions?: ReactNode;
}) {
  const text = TREE_ITEM[kind];
  const data = (name: string, value: string | boolean = itemId) => ({ [`data-${name}`]: value });
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const pending = useRef(false);
  const openMenu = (event: React.MouseEvent) => {
    event.preventDefault(); event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({ x: event.type === "contextmenu" ? event.clientX : rect.left,
      y: event.type === "contextmenu" ? event.clientY : rect.bottom + 4 });
  };
  const [pendingRemoval, setPendingRemoval] = useState(false);
  // The sentence of the last failure. A failed rename gives the typed title back to the form (ADR 0123).
  const [failure, setFailure] = useState<{ sentence: string; title?: string; focus: boolean }>();
  const currentOrder = Number(order);
  const canMove = Number.isInteger(currentOrder) && currentOrder >= 1;
  // The tree shows the change at the click, and the form closes. While another change of the tree waits, a submit
  // sends nothing and the form stays open.
  const submitUpdate = (nextTitle: string, nextOrder: string) => {
    if (pending.current || !nextTitle.trim()) return;
    const move = nextOrder !== order;
    const change = changes.begin(move ? { kind: "move", item: kind, id: itemId, order: nextOrder }
      : { kind: "rename", item: kind, id: itemId, title: nextTitle });
    if (change === undefined) return;
    pending.current = true;
    setFailure(undefined); setEditing(false); setMenu(undefined);
    const fail = (sentence: string) => {
      change.end();
      setFailure({ sentence, focus: focusIsFree(), ...(move ? {} : { title: nextTitle }) });
      if (!move) setEditing(true);
    };
    const update = { baseUrl, fetchImpl, cryptoImpl, projectId, title: nextTitle, order: nextOrder,
      expectedTreeRevision };
    void (kind === "chapter"
      ? updateOwnedChapter({ ...update, chapterId: itemId })
      : updateOwnedVolume({ ...update, volumeId: itemId })
    ).then((updated) => {
      if (updated.effect.kind === "authoritative_applied" || updated.effect.kind === "no_effect") {
        change.applied();
        onUpdated();
      } else if (updated.effect.kind === "conflicted") fail(TREE_CHANGED_SENTENCE);
      else fail(move ? `无法移动${text.noun}。` : `无法重命名${text.noun}。`);
    }).catch((error: unknown) => {
      fail(historicalAcknowledgementUnavailable(error) ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE
        : move ? "移动未确认。请重试。" : "重命名未确认，标题已保留。请按 Enter 重试。");
    }).finally(() => { pending.current = false; });
  };
  const content = <>
    {editing ? (
      <form
        {...data(`rename-${kind}`)}
        onSubmit={(event) => {
          event.preventDefault();
          const nextTitle = String(new FormData(event.currentTarget).get(`${kind}-title`) ?? "").trim();
          if (!nextTitle) return;
          submitUpdate(nextTitle, order);
        }}
      >
        <label>
          <input autoFocus={failure?.focus ?? true} name={`${kind}-title`} aria-label={text.titleLabel} required
            maxLength={1024} defaultValue={failure?.title ?? title}
            onBlur={(event) => submitUpdate(event.currentTarget.value.trim(), order)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !pending.current) { setEditing(false); setFailure(undefined); }
            }} />
        </label>
      </form>
    ) : kind === "volume" || onSelectChapter === undefined ? <span {...data(`${kind}-title`, true)}>{title}</span> : (
      <button type="button" data-chapter-id={itemId} data-chapter-title
        aria-current={itemId === selectedChapterId} onClick={() => onSelectChapter(itemId)}
        onPointerEnter={() => onChapterPointer?.(itemId, true)}
        onPointerLeave={() => onChapterPointer?.(itemId, false)}>{title}</button>
    )}
    <button type="button" {...{ [text.menuAttribute]: itemId }} aria-label={text.menuLabel} onClick={openMenu}>⋯</button>
    {menu === undefined ? null : <ChapterCreationMenu point={menu} onClose={() => setMenu(undefined)}>
      {creationActions}
      <button type="button" {...data(`begin-rename-${kind}`)}
        onClick={() => { setMenu(undefined); setFailure(undefined); setEditing(true); }}>重命名</button>
      <button
        type="button"
        {...data(`${kind}-move`, "up")}
        disabled={!canMove || currentOrder <= 1}
        onClick={() => {
          if (!canMove || currentOrder <= 1) return;
          submitUpdate(title, String(currentOrder - 1));
        }}
      >
        上移
      </button>
      <button
        type="button"
        {...data(`${kind}-move`, "down")}
        disabled={!canMove || currentOrder >= itemCount}
        onClick={() => {
          if (!canMove || currentOrder >= itemCount) return;
          submitUpdate(title, String(currentOrder + 1));
        }}
      >
        下移
      </button>
      {onRemove !== undefined ? <button type="button" {...data(`delete-${kind}`)}
        onClick={() => { setMenu(undefined); setPendingRemoval(true); }}>{text.deleteLabel}</button> : null}
    </ChapterCreationMenu>}
    {failure === undefined ? null : <p {...data(`rename-${kind}-error`, true)}>{failure.sentence}</p>}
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
    ? <li data-chapter-id={itemId} data-chapter-order={order} onContextMenu={openMenu}>{content}</li>
    : <div className="volume-row-actions" onContextMenu={openMenu}>{content}</div>;
}
