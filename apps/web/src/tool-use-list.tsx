import { useId, useState } from "react";

import type { ToolUseInspect } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { settledRun, type ShownRun } from "./assistant-run-outcome.ts";
import { usedEntries } from "./memory-writes.ts";
import { FoldSymbol } from "./ui-symbols.tsx";

/** The host of each URL of a `web_fetch` call, or the URL when it is not valid. */
function hosts(urls: readonly string[]): string {
  return urls.map((url) => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  }).join("、");
}

function toolUseLine(use: ToolUseInspect): string {
  const working = use.state === "working";
  switch (use.kind) {
    case "chapter_read":
      return working ? `正在读第 ${use.number} 章` : `读了「${use.title ?? ""}」`;
    case "keyword_search":
      return working ? `正在全书搜索「${use.query}」` : `在全书中搜索了「${use.query}」（${use.matches ?? 0} 处）`;
    case "hybrid_search":
      return working ? `正在按意思搜索「${use.question}」` : `按意思搜索了「${use.question}」（${use.passages ?? 0} 处）`;
    case "memory_read":
      return working ? "正在查看记忆" : `查看了记忆「${use.title ?? ""}」`;
    case "memory_search":
      return working ? `正在检索记忆「${use.query}」` : `检索了记忆「${use.query}」（${use.entries ?? 0} 条）`;
    case "skill_load":
      return working ? `正在使用技能「${use.skill}」` : `用了技能「${use.skill}」`;
    case "web_search":
      return working ? `正在网上搜索「${use.query}」` : `网上搜索了「${use.query}」`;
    case "web_fetch":
      return working ? `正在打开网页「${hosts(use.urls)}」` : `打开了网页「${hosts(use.urls)}」`;
  }
}

/**
 * The Tool Uses of a Run (ADR 0119): one plain line for each call that works or is done, in the order of the Run read.
 * While the Run works, the panel shows the list above the status line. A settled Run shows one line 做了 N 步 above its
 * first result, and the line opens the list of its done calls (ADR 0124). The panel shows it for the current turn and
 * for each history turn, from the shown data that the panel holds for the turn: the Run read, or the row of the
 * Conversation read (ADR 0115). A Run with no entry shows nothing. The list shows no text of a result (ADR 0040).
 * The fold changes only the `hidden` attribute of the list, so the panel does not take it as new content.
 */
export function ToolUseList({ run }: { run: ShownRun }) {
  const [open, setOpen] = useState(false);
  const list = useId();
  const settled = settledRun(run);
  // After the Run settles, the read of an entry that the answer used is in the memory line (ADR 0131).
  const used = new Set(settled ? usedEntries(run.results ?? []).map((entry) => entry.memoryEntryId) : []);
  const uses = (run.tool_uses ?? []).filter((use) => !settled || (use.state === "done"
    && !(use.kind === "memory_read" && use.memory_entry_id !== undefined && used.has(use.memory_entry_id))));
  if (uses.length === 0) return null;
  const lines = <ul className="assistant-skill-uses" id={list} aria-label="助手的步骤" data-assistant-tool-uses=""
    hidden={settled && !open}>
    {uses.map((use, index) => <li key={index} data-tool-use-state={use.state}>{toolUseLine(use)}</li>)}
  </ul>;
  return !settled ? lines : <div className="assistant-steps">
    <button type="button" aria-expanded={open} aria-controls={list} data-assistant-steps="" onClick={() => setOpen(!open)}>做了 {uses.length} 步<FoldSymbol /></button>
    {lines}
  </div>;
}
