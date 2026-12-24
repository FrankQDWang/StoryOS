import { useRef, useState } from "react";
import type { CreateChapterPlacement } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { givesKeyToComposition } from "./composing.ts";
import { createOwnedChapter } from "./create-chapter.ts";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import { focusIsFree, leftField, newCreateKey, type TreeChanges, useCreateRevision, useSubmitThatWaits }
  from "./tree-change.ts";

/** The form of a new Chapter. At the click it becomes the row of the new Chapter (ADR 0123). */
export function InlineCreateChapter(props: {
  projectId: string; volumeId: string; placement?: CreateChapterPlacement | undefined;
  onPendingChanged: (pending: boolean) => void; changes: TreeChanges;
  baseUrl: string; fetchImpl: typeof fetch; cryptoImpl: Crypto; onCreated: (chapterId: string) => void; onCancel: () => void;
}) {
  const pending = useRef(false);
  const closed = useRef(false);
  const [error, setError] = useState("");
  const [typed, setTyped] = useState<{ title: string; focus: boolean }>();
  const revisions = useCreateRevision();
  // The form creates one Chapter, so its row has one key from the first show to the answer.
  const [key] = useState(newCreateKey);
  const send = (title: string) => {
    const change = props.changes.begin({ kind: "create-chapter", key, volumeId: props.volumeId,
      placement: props.placement, title: title.trim() });
    if (change === undefined) return false;
    const revision = revisions.take(change.revision);
    pending.current = true; props.onPendingChanged(true); setError("");
    const fail = (sentence: string) => {
      change.end();
      setTyped({ title, focus: focusIsFree() });
      setError(sentence);
    };
    void change.send(() => createOwnedChapter({ ...props, title: title.trim(), expectedTreeRevision: revision }))
      .then((created) => {
        if (created.effect.kind === "authoritative_applied") {
          closed.current = true;
          change.applied(created.effect.chapter_id, created.receipt.author_action_sequence);
          props.onCreated(created.effect.chapter_id);
        } else fail(created.effect.kind === "conflicted" ? "目录已改变，请取消后重新选择位置。" : "无法在此位置创建章，请检查目录。" );
      }).catch((cause: unknown) => {
        revisions.keep(revision);
        fail(historicalAcknowledgementUnavailable(cause) ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE : "创建未确认，标题已保留。请按 Enter 重试。");
      }).finally(() => { pending.current = false; props.onPendingChanged(false); });
    return true;
  };
  const later = useSubmitThatWaits((title) => ({ kind: "create-chapter", key,
    volumeId: props.volumeId, placement: props.placement, title: title.trim() }), props.changes, send, props.onPendingChanged);
  const submit = (title: string) => {
    if (!title.trim() || pending.current || closed.current || props.changes.refuses()) return;
    if (!props.changes.waits()) { send(title); return; }
    pending.current = true; later.wait(title);
  };
  // The row has no identity before the answer, so it has no menu, and a click on it does nothing.
  const newItem = props.changes.newItem;
  const waiting = newItem?.kind === "create-chapter" ? newItem.title : later.waiting?.trim();
  if (waiting !== undefined) {
    return <li data-new-chapter=""><button type="button" data-chapter-title title={waiting}>{waiting}</button></li>;
  }
  return <li className="inline-chapter-creation">
    <form data-create-chapter={props.volumeId} onSubmit={(event) => {
      event.preventDefault(); submit(String(new FormData(event.currentTarget).get("chapter-title") ?? ""));
    }}>
      <input autoFocus={typed?.focus ?? true} name="chapter-title" aria-label="章标题" placeholder="章标题"
        maxLength={1024} defaultValue={typed?.title}
        onBlur={(event) => { if (leftField(event.currentTarget)) submit(event.currentTarget.value); }}
        onKeyDown={(event) => {
          if (givesKeyToComposition(event)) return;
          if (event.key === "Escape" && !pending.current) { closed.current = true; props.onCancel(); }
        }} />
      {error ? <p data-create-chapter-error role="alert">{error}</p> : null}
    </form>
  </li>;
}
