import { useEffect, useState, type RefObject } from "react";

import { listProjectConversations } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  ListProjectConversationsResponse, ProjectScope,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { Menu, type MenuRow } from "./menu.tsx";
import { relativeTime } from "./relative-time.ts";
import { ForkSymbol } from "./ui-symbols.tsx";

const CONVERSATION_LIST_UNAVAILABLE_SENTENCE = "无法读取历史对话，请稍后再试。";
const MENU_WIDTH = 300;
// The limit cuts a row in half, so that the author sees that the list scrolls.
const MENU_MAX_HEIGHT = 405;

/**
 * The menu of 历史对话: the Project Conversations of the Project, the newest first, each with the relative time of its
 * newest Run (ADR 0094). The open Conversation has the check, and a choice of it reads it again, as an open does. The
 * menu reads the Host each time it opens. An entry has no rename control, no delete control, and no other control of a
 * Conversation.
 */
export function ConversationHistoryMenu({ scope, baseUrl, fetchImpl, currentConversationId, control, onSelect,
  onClose }: {
  scope: ProjectScope;
  baseUrl: string;
  fetchImpl: typeof fetch;
  currentConversationId: string | undefined;
  control: RefObject<HTMLElement | null>;
  onSelect: (conversationId: string) => void;
  onClose: () => void;
}) {
  const [list, setList] = useState<ListProjectConversationsResponse>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    void listProjectConversations({ baseUrl, fetchImpl, projectId: scope.project_id }).then((response) => {
      if (!active) return;
      if (response.project_scope.owner_user_id === scope.owner_user_id
        && response.project_scope.project_id === scope.project_id) setList(response);
      else setFailed(true);
    }, () => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, [baseUrl, fetchImpl, scope.owner_user_id, scope.project_id]);
  const now = new Date();
  const rows: MenuRow[] = failed || list === undefined ? [] : list.conversations.map((entry) => ({
    key: entry.conversation_id, label: entry.label.trim() || "无标题对话",
    // A branch has the fork before its label (ADR 0140).
    ...(entry.branched_from === undefined ? {} : { symbol: <ForkSymbol size={15} name="分出的对话" /> }),
    checked: entry.conversation_id === currentConversationId,
    note: <time dateTime={entry.newest_run_created_at}>{relativeTime(new Date(entry.newest_run_created_at), now)}</time>,
    data: { "data-assistant-conversation-entry": entry.conversation_id },
    onChoose: () => onSelect(entry.conversation_id) }));
  const status = failed ? CONVERSATION_LIST_UNAVAILABLE_SENTENCE : list === undefined ? "正在读取…"
    : rows.length === 0 ? "还没有对话。" : list.completeness === "truncated" ? "只显示最近的对话。" : undefined;
  return <Menu label="历史对话" marker="data-assistant-conversation-list" control={control} onClose={onClose}
    groups={[{ heading: "历史对话", rows, ...(status === undefined ? {} : { status }) }]} place={() => {
      const box = control.current?.getBoundingClientRect();
      return { x: box?.right ?? 0, y: (box?.bottom ?? 0) + 6, width: MENU_WIDTH, edge: "right", side: "below",
        maxHeight: MENU_MAX_HEIGHT };
    }} />;
}
