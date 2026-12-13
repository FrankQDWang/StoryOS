import type { ToolUseInspect } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { settledRun, type ShownRun } from "./assistant-run-outcome.ts";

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
 * While the Run works, the panel shows the list above the status line. A settled Run shows only its done calls, in the
 * place of the list of what the assistant read, for the current turn and for each history turn, from the shown data
 * that the panel holds for the turn: the Run read, or the row of the Conversation read (ADR 0115). A Run with no entry
 * shows no list. The list has no control and shows no text of a result (ADR 0040).
 */
export function ToolUseList({ run }: { run: ShownRun }) {
  const uses = (run.tool_uses ?? []).filter((use) => !settledRun(run) || use.state === "done");
  return uses.length === 0 ? null
    : <ul className="assistant-skill-uses" aria-label="助手的步骤" data-assistant-tool-uses="">
      {uses.map((use, index) => <li key={index} data-tool-use-state={use.state}>{toolUseLine(use)}</li>)}
    </ul>;
}
