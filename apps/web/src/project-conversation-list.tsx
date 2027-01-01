import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";

import { listProjectConversations } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  ListProjectConversationsResponse, ProjectConversationEntry, ProjectScope,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { Menu, type MenuRow } from "./menu.tsx";
import { relativeTime } from "./relative-time.ts";
import { ForkSymbol } from "./ui-symbols.tsx";

const CONVERSATION_LIST_UNAVAILABLE_SENTENCE = "无法读取历史对话，请稍后再试。";
const MENU_WIDTH = 300;
// The limit cuts a row in half, so that the author sees that the list scrolls.
const MENU_MAX_HEIGHT = 405;

const labelOf = (entry: ProjectConversationEntry): string => entry.label.trim() || "无标题对话";

function EntryTime({ entry, now }: { entry: ProjectConversationEntry; now: Date }) {
  return <time dateTime={entry.newest_run_created_at}>{relativeTime(new Date(entry.newest_run_created_at), now)}</time>;
}

type ConversationReads = { scope: ProjectScope; baseUrl: string; fetchImpl: typeof fetch };

/** The Project Conversations, the newest first. An answer of another Project is a failure. */
async function readConversations({ scope, baseUrl, fetchImpl }: ConversationReads): Promise<ListProjectConversationsResponse> {
  const response = await listProjectConversations({ baseUrl, fetchImpl, projectId: scope.project_id });
  if (response.project_scope.owner_user_id !== scope.owner_user_id
    || response.project_scope.project_id !== scope.project_id) throw new Error("The answer is of another Project.");
  return response;
}

/** The kept list: the last answer, "failed" after a failed read with no earlier answer, or `undefined` before the first end of a read. */
type KeptConversations = ListProjectConversationsResponse | "failed" | undefined;

/**
 * The list of the Project Conversations that the panel keeps (ADR 0175), and the step that reads it again. The answer of
 * the read that started last replaces the list. The answer of an earlier read only fills an empty list, and a failed
 * read keeps the list. The first read starts when `ready` is true, after the end of `after`, and not after another read.
 */
export function useProjectConversations(reads: ConversationReads | undefined,
  { ready, after }: { ready: boolean; after: Promise<unknown> | undefined }) {
  const [list, setList] = useState<KeptConversations>();
  const started = useRef(0);
  const read = () => {
    if (reads === undefined) return;
    const mine = started.current += 1;
    const isLast = () => mine === started.current;
    setList((kept) => kept === "failed" ? undefined : kept);
    readConversations(reads).then((answer) => {
      if (isLast()) setList(answer);
      else setList((kept) => typeof kept === "object" ? kept : answer);
    }, () => { if (isLast()) setList((kept) => kept ?? "failed"); });
  };
  const readFirst = useEffectEvent(() => { if (started.current === 0) read(); });
  useEffect(() => {
    if (!ready) return;
    let active = true;
    void Promise.resolve(after).then(() => { if (active) readFirst(); });
    return () => { active = false; };
  }, [ready, after]);
  return { list, read };
}

/**
 * The line of an empty panel that opens the newest Conversation (docs/design/ui-standards.md, "Writing assistant"). With
 * no Conversation and with no kept list, it shows nothing.
 */
export function LastConversationLine({ list, now, disabled, onSelect }: {
  list: KeptConversations;
  now: Date;
  disabled: boolean;
  onSelect: (conversationId: string) => void;
}) {
  const entry = typeof list === "object" ? list.conversations[0] : undefined;
  return entry === undefined ? null : <p className="assistant-last-conversation" data-last-conversation="" aria-live="off">
    <span>上次的对话：</span><button type="button" disabled={disabled}
      onClick={() => onSelect(entry.conversation_id)}>{labelOf(entry)}</button><EntryTime entry={entry} now={now} />
  </p>;
}

/**
 * The menu of 历史对话: the Project Conversations of the kept list, the newest first, each with the relative time of its
 * newest Run. The open Conversation has the check, and a choice of it reads it again, as an open does. An entry has no
 * rename control, no delete control, and no other control of a Conversation.
 */
export function ConversationHistoryMenu({ list, currentConversationId, control, onSelect, onClose }: {
  list: KeptConversations;
  currentConversationId: string | undefined;
  control: RefObject<HTMLElement | null>;
  onSelect: (conversationId: string) => void;
  onClose: () => void;
}) {
  const now = new Date();
  const rows: MenuRow[] = typeof list !== "object" ? [] : list.conversations.map((entry) => ({
    key: entry.conversation_id, label: labelOf(entry),
    // A branch has the fork before its label (ADR 0140).
    ...(entry.branched_from === undefined ? {} : { symbol: <ForkSymbol size={15} name="分出的对话" /> }),
    checked: entry.conversation_id === currentConversationId,
    note: <EntryTime entry={entry} now={now} />,
    data: { "data-assistant-conversation-entry": entry.conversation_id },
    onChoose: () => onSelect(entry.conversation_id) }));
  const status = list === "failed" ? CONVERSATION_LIST_UNAVAILABLE_SENTENCE : list === undefined ? "正在读取…"
    : rows.length === 0 ? "还没有对话。" : list.completeness === "truncated" ? "只显示最近的对话。" : undefined;
  return <Menu label="历史对话" marker="data-assistant-conversation-list" control={control} onClose={onClose}
    groups={[{ heading: "历史对话", rows, ...(status === undefined ? {} : { status }) }]} place={() => {
      const box = control.current?.getBoundingClientRect();
      return { x: box?.right ?? 0, y: (box?.bottom ?? 0) + 6, width: MENU_WIDTH, edge: "right", side: "below",
        maxHeight: MENU_MAX_HEIGHT };
    }} />;
}
