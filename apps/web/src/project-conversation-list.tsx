import { useEffect, useState, type RefObject } from "react";

import { listProjectConversations } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  ListProjectConversationsResponse, ProjectScope,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { Menu, type MenuGroup, type MenuRow } from "./menu.tsx";
import { relativeTime } from "./relative-time.ts";

const CONVERSATION_LIST_UNAVAILABLE_SENTENCE = "无法读取历史对话，请稍后再试。";
const MENU_WIDTH = 300;
const MENU_MAX_HEIGHT = 420;

/** A row of the menu that tells the state of the list. The author cannot choose it. */
const line = (key: string, label: string): MenuRow => ({ key, label, disabled: true, onChoose: () => undefined });

/**
 * The menu of 历史对话: the Project Conversations of the Project, the newest first, each with the relative time of its
 * newest Run (ADR 0094). The open Conversation has the check. The menu reads the Host each time it opens. An entry has no
 * rename control, no delete control, and no other control of a Conversation.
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
  const entries: MenuRow[] = failed ? [line("failed", CONVERSATION_LIST_UNAVAILABLE_SENTENCE)]
    : list === undefined ? [line("reading", "正在读取…")]
      : list.conversations.length === 0 ? [line("empty", "还没有对话。")]
        : list.conversations.map((entry) => {
          const current = entry.conversation_id === currentConversationId;
          return { key: entry.conversation_id, label: entry.label.trim() || "无标题对话", checked: current,
            note: <time dateTime={entry.newest_run_created_at}>
              {relativeTime(new Date(entry.newest_run_created_at), now)}</time>,
            data: { "data-assistant-conversation-entry": entry.conversation_id },
            onChoose: () => {
              if (!current) onSelect(entry.conversation_id);
            } };
        });
  const groups: MenuGroup[] = [{ heading: "历史对话", rows: entries }];
  if (!failed && list?.completeness === "truncated") groups.push({ rows: [line("truncated", "只显示最近的对话。")] });
  return <Menu label="历史对话" marker="data-assistant-conversation-list" control={control} onClose={onClose}
    groups={groups} place={() => {
      const box = control.current?.getBoundingClientRect();
      return { x: box?.right ?? 0, y: (box?.bottom ?? 0) + 6, width: MENU_WIDTH, edge: "right", side: "below",
        maxHeight: MENU_MAX_HEIGHT };
    }} />;
}
