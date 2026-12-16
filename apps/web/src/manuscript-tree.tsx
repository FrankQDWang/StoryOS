import { Fragment, useRef, useState } from "react";

import type { GetManuscriptTreeResponse, CreateChapterPlacement } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { InlineCreateChapter } from "./inline-create-chapter.tsx";
import { ChapterCreationMenu } from "./chapter-creation-menu.tsx";
import { createOwnedVolume } from "./create-volume.ts";
import {
  HISTORICAL_ACKNOWLEDGEMENT_MESSAGE,
  historicalAcknowledgementUnavailable,
} from "./historical-acknowledgement.ts";
import { TreeItemActions } from "./tree-item-actions.tsx";
import { focusIsFree, TREE_CHANGED_SENTENCE, type TreeChanges, useCreateRevision, useSubmitThatWaits } from "./tree-change.ts";

/** The form of a new Volume. At the click it becomes the row of the new Volume (ADR 0123). */
function CreateVolumeForm({
  projectId,
  baseUrl,
  fetchImpl,
  cryptoImpl,
  changes,
  onCreated,
  onCancel,
  onPendingChanged,
}: {
  projectId: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  changes: TreeChanges;
  onCreated: () => void;
  onCancel: () => void;
  onPendingChanged: (pending: boolean) => void;
}) {
  const [failure, setFailure] = useState<{ sentence: string; title: string; focus: boolean }>();
  const pending = useRef(false);
  const closed = useRef(false);
  const revisions = useCreateRevision();
  const send = (value: string) => {
    const title = value.trim();
    const change = changes.begin({ kind: "create-volume", title });
    if (change === undefined) return false;
    const revision = revisions.take(change.revision);
    pending.current = true; onPendingChanged(true); setFailure(undefined);
    const fail = (sentence: string) => {
      change.end();
      setFailure({ sentence, title: value, focus: focusIsFree() });
    };
    void createOwnedVolume({
      baseUrl,
      fetchImpl,
      cryptoImpl,
      projectId,
      title,
      expectedTreeRevision: revision,
    }).then((created) => {
      if (created.effect.kind === "authoritative_applied") {
        closed.current = true;
        change.applied(created.effect.volume_id);
        onCreated();
      } else fail(created.effect.kind === "conflicted" ? TREE_CHANGED_SENTENCE : "无法创建卷，请检查标题。");
    }).catch((error: unknown) => {
      revisions.keep(revision);
      fail(historicalAcknowledgementUnavailable(error) ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE
        : "创建未确认，标题已保留。请按 Enter 重试。");
    }).finally(() => { pending.current = false; onPendingChanged(false); });
    return true;
  };
  const later = useSubmitThatWaits(changes, send, onPendingChanged);
  const submit = (value: string) => {
    if (!value.trim() || pending.current || closed.current) return;
    if (!changes.waits()) { send(value); return; }
    pending.current = true; later.wait(value);
  };
  // The row has no identity before the answer, so it has no menu, and its expand button does nothing.
  const waiting = changes.newItem?.kind === "create-volume" ? changes.newItem.title : later.waiting?.trim();
  if (waiting !== undefined) {
    return <li data-new-volume=""><div className="volume-row">
      <button type="button" data-volume-expand="" aria-hidden="true" tabIndex={-1}>▾</button>
      <div className="volume-row-actions"><span data-volume-title>{waiting}</span></div>
    </div></li>;
  }
  return (
    <li className="inline-volume-creation"><form
      data-create-volume={projectId}
      onSubmit={(event) => { event.preventDefault(); submit(String(new FormData(event.currentTarget).get("volume-title") ?? "")); }}
    >
      <input autoFocus={failure?.focus ?? true} name="volume-title" aria-label="卷标题" placeholder="卷标题" required
        maxLength={1024} defaultValue={failure?.title} onBlur={(event) => submit(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !pending.current) { closed.current = true; onCancel(); }
        }} />
      {failure === undefined ? null : <p data-create-volume-error>{failure.sentence}</p>}
    </form></li>
  );
}

export function ManuscriptTree({
  projectId,
  tree,
  changes,
  baseUrl,
  fetchImpl,
  cryptoImpl,
  selectedChapterId,
  onSelectChapter,
  onChapterPointer,
  onChapterCreated,
  onVolumeUpdated,
  onRemoveChapter,
  onRemoveVolume,
}: {
  projectId: string;
  /** The tree with the change that the Server did not confirm. */
  tree: GetManuscriptTreeResponse;
  changes: TreeChanges;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  selectedChapterId?: string;
  onSelectChapter?: (chapterId: string) => void;
  onChapterPointer?: ((chapterId: string, inside: boolean) => void) | undefined;
  onChapterCreated: (chapterId: string) => void;
  onVolumeUpdated: () => void;
  onRemoveChapter?: (chapterId: string) => void;
  onRemoveVolume?: (volumeId: string) => void;
}) {
  const pendingCreation = useRef(false);
  const [creation, setCreation] = useState<{ volumeId: string; placement?: CreateChapterPlacement }>();
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const [creatingVolume, setCreatingVolume] = useState(false);
  // A create form opens while a change of the tree waits (#2308), but not while the read can change the view between
  // the Project with no Chapter and the workspace: that view has another tree, so the form would go away.
  const hasChapter = (read: typeof tree | undefined) => read?.volumes.some((volume) => volume.chapters.length > 0);
  const blocked = () => pendingCreation.current
    || (changes.waits() && hasChapter(tree) !== hasChapter(changes.tree));
  const begin = (volumeId: string, placement?: CreateChapterPlacement) => {
    if (blocked()) return;
    setMenu(undefined); setCreatingVolume(false);
    setCreation({ volumeId, ...(placement === undefined ? {} : { placement }) });
    setCollapsedVolumes((current) => new Set([...current].filter((id) => id !== volumeId)));
  };
  const openMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    setMenu({ x: rect.left, y: rect.bottom + 4 });
  };
  const volumeCount = tree.volumes.length;
  const [collapsedVolumes, setCollapsedVolumes] = useState<ReadonlySet<string>>(() => new Set());
  const renderCreation = () => creation === undefined ? null : <InlineCreateChapter
    projectId={projectId} volumeId={creation.volumeId}
    placement={creation.placement} baseUrl={baseUrl} fetchImpl={fetchImpl} cryptoImpl={cryptoImpl} changes={changes}
    onPendingChanged={(pending) => { pendingCreation.current = pending; }}
    onCancel={() => setCreation(undefined)} onCreated={(chapterId) => { setCreation(undefined); onChapterCreated(chapterId); }} />;
  return (
    <nav aria-label="稿件目录" aria-busy={changes.waits() || undefined}>
      <div className="tree-heading">目录<button type="button" data-add-chapter
        aria-label="目录菜单" onClick={openMenu}>＋</button></div>
      {menu === undefined ? null : <ChapterCreationMenu point={menu} onClose={() => setMenu(undefined)}>
        <button type="button" data-create-volume-action onClick={() => {
          if (blocked()) return;
          setCreation(undefined); setCreatingVolume(true);
        }}>创建卷</button>
        <button type="button" data-chapter-placement="append" disabled={tree.volumes.length === 0}
          onClick={() => begin(tree.volumes[tree.volumes.length - 1]!.volume_id)}>
          创建章{tree.volumes.length === 0 ? "（请先创建卷）" : null}</button>
      </ChapterCreationMenu>}
      <ul>
        {tree.volumes.map((volume) => {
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
                {expanded ? "▾" : "▸"}
              </button>
              <TreeItemActions
                  kind="volume"
                  projectId={projectId}
                  itemId={volume.volume_id}
                  title={volume.title}
                  order={volume.order}
                  itemCount={volumeCount}
                  expectedTreeRevision={tree.tree_revision}
                  baseUrl={baseUrl}
                  fetchImpl={fetchImpl}
                  cryptoImpl={cryptoImpl}
                  changes={changes}
                  onUpdated={onVolumeUpdated}
                  creationActions={<button type="button" data-chapter-placement="append"
                    onClick={() => begin(volume.volume_id)}>创建章</button>}
                  onRemove={onRemoveVolume}
                />
              </div>
              <ul>
                {volume.chapters.map((chapter) => (
                  <Fragment key={chapter.chapter_id}>
                  {creation?.volumeId === volume.volume_id && creation.placement?.kind === "before"
                    && creation.placement.chapter_id === chapter.chapter_id ? renderCreation() : null}
                  <TreeItemActions
                    kind="chapter"
                    key={chapter.chapter_id}
                    projectId={projectId}
                    itemId={chapter.chapter_id}
                    title={chapter.title}
                    order={chapter.order}
                    itemCount={volume.chapters.length}
                    expectedTreeRevision={tree.tree_revision}
                    selectedChapterId={selectedChapterId}
                    onSelectChapter={onSelectChapter}
                    onChapterPointer={onChapterPointer}
                    onRemove={onRemoveChapter}
                    baseUrl={baseUrl}
                    fetchImpl={fetchImpl}
                    cryptoImpl={cryptoImpl}
                    changes={changes}
                    onUpdated={onVolumeUpdated}
                    creationActions={<>
                      <button type="button" data-chapter-placement="before"
                        onClick={() => begin(volume.volume_id, { kind: "before", chapter_id: chapter.chapter_id })}>在上方创建章</button>
                      <button type="button" data-chapter-placement="after"
                        onClick={() => begin(volume.volume_id, { kind: "after", chapter_id: chapter.chapter_id })}>在下方创建章</button>
                    </>}
                  />
                  {creation?.volumeId === volume.volume_id && creation.placement?.kind === "after"
                    && creation.placement.chapter_id === chapter.chapter_id ? renderCreation() : null}
                  </Fragment>
                ))}
                {creation?.volumeId === volume.volume_id && creation.placement === undefined ? renderCreation() : null}
              </ul>
            </li>
          );
        })}
        {creatingVolume ? <CreateVolumeForm projectId={projectId}
          baseUrl={baseUrl} fetchImpl={fetchImpl} cryptoImpl={cryptoImpl}
          changes={changes} onPendingChanged={(pending) => { pendingCreation.current = pending; }}
          onCancel={() => setCreatingVolume(false)} onCreated={() => { setCreatingVolume(false); onVolumeUpdated(); }} /> : null}
      </ul>
    </nav>
  );
}
