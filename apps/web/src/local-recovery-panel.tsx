import { earlierJournalKey, openProposalKey, RECOVERY_PAGE_SIZE, removedChapterKey } from "./local-recovery-record.ts";
import { useEffect, useEffectEvent, useState } from "react";
import { openJournalDatabase } from "./editor-session.ts";
import type { EditorWorkspace } from "./editor-types.ts";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { readLocalRecovery, retainLocalRecovery, type StoredRecovery, type EarlierJournalText, type LocalRecoveryMaterial,
  type OpenProposalText, type RemovedChapterText } from "./local-edit-recovery.ts";

const reasons = {
  admission_expired: "原写入请求已过期",
  binding_changed: "原写入位置或会话已改变",
  direct_edit_intent_unrecoverable: "服务器无法恢复原写入请求",
};

/** The reason of the text of a Chapter that another tab removed (issue 2211). */
export const REMOVED_CHAPTER_SENTENCE = "所在章节已被删除";
/** The reason of the text of a paragraph that an open candidate kept on the Server (ADR 0135). */
export const OPEN_PROPOSAL_SENTENCE = "这段有待处理的建议，未写入正文";

/** The reason of a text that the tab could not save (ADR 0158). */
export const UNSAVED_SENTENCE = "未能保存";

/** The kept texts of a Project with no Chapter, which has no Editor Session (#2606). */
export function StoredRecoveryPanel({ scope, cryptoImpl }: { scope: StoredRecovery["project_scope"]; cryptoImpl: Crypto }) {
  const [stored, setStored] = useState<StoredRecovery>();
  useEffect(() => {
    const opened = openJournalDatabase(globalThis.indexedDB, scope, cryptoImpl,
      RELEASE_1_PROTOCOL_PROFILE.max_json_string_utf8_bytes);
    let active = true;
    // A Journal that does not open shows no list, and each later open of a Chapter tells it.
    void opened.then((database) => { if (active) setStored({ database, project_scope: scope }); }, () => {});
    return () => {
      active = false;
      void opened.then((database) => { database.close(); }, () => {});
    };
  }, [scope.owner_user_id, scope.project_id, cryptoImpl]);
  return stored === undefined ? null : <LocalRecoveryPanel workspace={stored} />;
}

export function LocalRecoveryPanel({ workspace, refreshKey, listWrites, inputWritten, onContinue }: {
  workspace: EditorWorkspace | StoredRecovery;
  /** The panel reads the Journal again at each new value. */
  refreshKey?: unknown;
  /** Changes when the open editor writes input into the list. */
  listWrites?: number | undefined;
  /** Resolves when the input from before the stop is in the Journal or in the list. */
  inputWritten?: () => Promise<void>;
  /** The Project of a stored Journal has no row that waits for a choice of the author. */
  onContinue?: () => Promise<void>;
}) {
  const [materials, setMaterials] = useState<(LocalRecoveryMaterial | EarlierJournalText | RemovedChapterText
    | OpenProposalText)[]>([]);
  const [failure, setFailure] = useState<string>();
  const [busy, setBusy] = useState(false);
  /** Shows the first page, or the page after `after`. A read that ends after `isCurrent` changes nothing. */
  const show = async (sentence: string, after?: typeof materials[number], isCurrent = () => true) => {
    try {
      const next = await readLocalRecovery(workspace, after).catch(async (error: unknown) => {
        if (!("partition" in workspace)) throw error;
        // The kept texts are not in the Journal of the editor, so they also show when that Journal does not read.
        const kept = await readLocalRecovery({ database: workspace.database, project_scope: workspace.partition.project_scope }, after);
        if (kept.length === 0 && after === undefined) throw error;
        return kept;
      });
      if (!isCurrent()) return;
      // After a full last page there is no more, so that page stays.
      if (next.length > 0 || after === undefined) setMaterials(next);
      setFailure(undefined);
    } catch {
      if (isCurrent()) setFailure(sentence);
    }
  };
  const showFirst = useEffectEvent((isCurrent: () => boolean) => show("无法读取本地恢复内容", undefined, isCurrent));
  useEffect(() => {
    let active = true;
    void showFirst(() => active);
    return () => { active = false; };
  }, [workspace, refreshKey, listWrites]);
  if (materials.length === 0 && !failure) return null;
  return <section className="editor-recovery" aria-label="本地恢复内容" data-local-recovery="">
    <header className="editor-recovery-heading">
      <span>未应用的本地修改</span>
      <h2>本地恢复内容</h2>
      <p>这些修改没有写入服务器正文。内容保留在此浏览器中，可查看和复制。</p>
    </header>
    {materials.flatMap((item) => "others" in item ? [item, ...item.others ?? []] : [item]).map((material) => {
      const copy = <>
        <div className="editor-recovery-copy"><span>完整内容</span>
          <pre data-local-recovery-text="">{material.text ?? ""}</pre>
        </div>
        <button type="button" data-local-recovery-copy="" onClick={() => {
          void navigator.clipboard.writeText(material.text ?? "").catch(() => setFailure("复制失败，请选择上方完整内容复制"));
        }}>复制完整内容</button>
      </>;
      if (material.disposition === "retained_from_earlier_journal") {
        return <article key={earlierJournalKey(material)}>
          <p>{material.proposal_target ? "候选修改" : "正文修改"} · {UNSAVED_SENTENCE}</p>
          {copy}
          <p>已保留供手动重新输入；原修改未标记为已保存。</p>
        </article>;
      }
      if (material.disposition === "retained_from_removed_chapter") {
        return <article key={removedChapterKey(material)}>
          <p>{material.proposal_target ? "候选修改" : "正文修改"} · {REMOVED_CHAPTER_SENTENCE}</p>
          {copy}
          <p>已保留供手动重新输入；原修改未标记为已保存。</p>
        </article>;
      }
      if (material.disposition === "retained_from_open_proposal") {
        return <article key={openProposalKey(material)}>
          <p>正文修改 · {OPEN_PROPOSAL_SENTENCE}</p>
          {copy}
          <p>已保留供手动重新输入；原修改未标记为已保存。</p>
        </article>;
      }
      const settlement = material.group.settlement;
      if (settlement.kind !== "outcome_query_requires_reconfirmation") return null;
      return <article key={material.group.journal_submission_group_id}>
        <p>{material.group.frozen_request_body.proposal_target ? "候选修改" : "正文修改"} · {reasons[settlement.reconfirmation_reason]}</p>
        {copy}
        {material.disposition === "awaiting_author_choice" && "partition" in workspace ? <>
          <p>继续后，编辑区显示当前服务器正文；上方未应用修改仍会保留，不会自动重试。请自行选择位置重新输入。</p>
          <button type="button" data-local-recovery-continue="" disabled={busy} onClick={() => {
            setBusy(true);
            void (inputWritten?.() ?? Promise.resolve())
              .then(() => retainLocalRecovery(workspace, material.group.journal_submission_group_id))
              .then(onContinue).catch(() => setFailure("无法继续编辑，恢复内容仍保留"))
              .finally(() => setBusy(false));
          }}>保留恢复内容并继续当前正文</button>
        </> : <p>已保留供手动重新输入；原修改未标记为已保存。</p>}
      </article>;
    })}
    {materials.filter((item) => item.disposition !== "awaiting_author_choice").length === RECOVERY_PAGE_SIZE
      ? <button type="button" onClick={() => { void show("无法读取更多恢复内容", materials.at(-1)); }}>更多恢复内容</button> : null}
    <button type="button" onClick={() => { void show("无法读取恢复内容"); }}>返回恢复内容首页</button>
    {failure ? <p role="alert">{failure}</p> : null}
  </section>;
}
