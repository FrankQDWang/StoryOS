/** The symbols of the Web Client (docs/design/ui-standards.md), in the text colour of their control. */

import type { ToolUseInspect } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { CHECK, CROSS, line } from "./ui-symbols-dom.ts";

const symbol = { viewBox: "0 0 16 16", "aria-hidden": true, focusable: false } as const;

/** The return arrow of the send button. */
export const SendSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M13 3.6v3.6a2.3 2.3 0 0 1-2.3 2.3H3M6 6.4L2.9 9.5 6 12.6" {...line} />
</svg>;

/** The spark of a Skill. With `name`, the spark is an image with that name. */
export const SkillSymbol = ({ name }: { name?: string }) => <svg {...symbol}
  {...name === undefined ? {} : { role: "img", "aria-label": name, "aria-hidden": undefined }} width="12" height="12">
  <path d="M8 1.5l1.5 5 5 1.5-5 1.5-1.5 5-1.5-5-5-1.5 5-1.5z" fill="currentColor" />
</svg>;

/** The lines of a Selection Reference. */
export const ReferenceSymbol = () => <svg {...symbol} width="12" height="12">
  <path d="M3 4h10M3 8h10M3 12h6" {...line} />
</svg>;

export const ClockSymbol = () => <svg {...symbol} width="16" height="16">
  <circle cx="8" cy="8" r="5.7" {...line} />
  <path d="M8 4.8V8l2.2 1.5" {...line} />
</svg>;

export const RemoveSymbol = () => <svg {...symbol} width={CROSS.size} height={CROSS.size}>
  <path d={CROSS.path} {...line} />
</svg>;

export const CheckSymbol = () => <svg {...symbol} width={CHECK.size} height={CHECK.size}>
  <path d={CHECK.path} {...line} />
</svg>;

export const SettingsSymbol = () => <svg {...symbol} viewBox="0 0 20 20" width="18" height="18">
  <circle cx="10" cy="10" r="2.6" {...line} />
  <path d="M10 2.5v2.2M10 15.3v2.2M2.5 10h2.2M15.3 10h2.2M4.7 4.7l1.6 1.6M13.7 13.7l1.6 1.6M4.7 15.3l1.6-1.6M13.7 6.3l1.6-1.6"
    {...line} />
  <circle cx="10" cy="10" r="5.4" {...line} />
</svg>;

export const DownloadSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M8 2.5v7.6M5 7.3l3 3 3-3M3 13h10" {...line} />
</svg>;

/** The symbols of the items of the settings navigation: 项目指令, 记忆, and 人物. */
export const InstructionSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M4 2.5h5.5L12 5v8.5H4z M6 7.5h4M6 10h4" {...line} />
</svg>;

/** The bookmark of 记忆. The memory line of an answer shows it at 14 px. */
export const MemorySymbol = ({ size = 16 }: { size?: number } = {}) => <svg {...symbol} width={size} height={size}>
  <path d="M4.5 2.5h7v11L8 10.8l-3.5 2.7z" {...line} />
</svg>;

export const CharacterSymbol = () => <svg {...symbol} width="16" height="16">
  <circle cx="8" cy="5.3" r="2.6" {...line} />
  <path d="M3 13.3c.5-2.7 2.5-4 5-4s4.5 1.3 5 4" {...line} />
</svg>;

/** The lines of text of the settings section 正文. */
export const TextLinesSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M3 3.5h10M3 8h10M3 12.5h6" {...line} />
</svg>;

/** The panel of the writing assistant, at the right of the window. */
export const PanelSymbol = () => <svg {...symbol} width="16" height="16">
  <rect x="2" y="3" width="12" height="10" rx="2" {...line} />
  <path d="M10 3v10" {...line} />
</svg>;

export const SearchSymbol = () => <svg {...symbol} viewBox="0 0 20 20" width="15" height="15">
  <circle cx="8" cy="8" r="5.5" {...line} />
  <path d="m12 12 5 5" {...line} />
</svg>;

export const DownSymbol = () => <svg {...symbol} width="10" height="10">
  <path d="M4 6l4 4 4-4" {...line} />
</svg>;

export const PlusSymbol = () => <svg {...symbol} width="14" height="14">
  <path d="M8 3v10M3 8h10" {...line} />
</svg>;

/** The cross that closes a card. */
export const CloseSymbol = () => <svg {...symbol} width="14" height="14">
  <path d={CROSS.path} {...line} />
</svg>;

/** Two sheets, one over the other: 复制. */
export const CopySymbol = () => <svg {...symbol} width="16" height="16">
  <rect x="5.5" y="5.5" width="8" height="8" rx="1.8" {...line} />
  <path d="M10.5 5.5V4.3a1.8 1.8 0 0 0-1.8-1.8H4.3a1.8 1.8 0 0 0-1.8 1.8v4.4a1.8 1.8 0 0 0 1.8 1.8h1.2" {...line} />
</svg>;

/** A round arrow: 重新生成. */
export const AgainSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M13 8a5 5 0 1 1-1.5-3.6L13 5.9" {...line} />
  <path d="M13 2.8v3.1H9.9" {...line} />
</svg>;

/** A fork: 从这里分出新对话, and a branch in 历史对话. With `name`, the fork is an image with that name. */
export const ForkSymbol = ({ size = 16, name }: { size?: number; name?: string } = {}) => <svg {...symbol}
  {...name === undefined ? {} : { role: "img", "aria-label": name, "aria-hidden": undefined }} width={size} height={size}>
  <path d="M8 13.5V9.3M8 9.3L3.6 4.9M8 9.3l4.4-4.4M3.5 7.8V4.8h3M12.5 7.8V4.8h-3" {...line} />
</svg>;

/** The arrows of the version switch: 上一版 and 下一版. */
export const PreviousSymbol = () => <svg {...symbol} width="12" height="12">
  <path d="M10 4L6 8l4 4" {...line} />
</svg>;

export const NextSymbol = () => <svg {...symbol} width="12" height="12">
  <path d="M6 4l4 4-4 4" {...line} />
</svg>;

/** The arrow of a fold. It turns down when the fold is open. */
export const FoldSymbol = () => <svg {...symbol} width="11" height="11">
  <path d="M6 4l4 4-4 4" {...line} />
</svg>;

/** 正文: the kind of a paragraph. */
export const BodyTextSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M3.5 4V3h9v1M8 3v10M6.2 13h3.6" {...line} />
</svg>;

/** 小标题: the kind of a small heading. */
export const HeadingSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M4 3v10M12 3v10M4 8h8" {...line} />
</svg>;

/** 首行空两格: the first line of a paragraph two characters in. */
export const IndentedSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M6.5 3.5h7M2.5 8h11M2.5 12.5h11M2.5 2v3" {...line} />
</svg>;

/** 顶格: the first line of a paragraph at the edge. */
export const FlushSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M2.5 3.5h11M2.5 8h11M2.5 12.5h11" {...line} />
</svg>;

/** The handle of a paragraph: six points. */
export const HandleSymbol = () => <svg {...symbol} width="16" height="16">
  {[4, 8, 12].flatMap((y) => [6, 10].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.2" fill="currentColor" />))}
</svg>;

/** 添加到对话: a speech bubble. */
export const ConversationSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M3 3.5h10v7H7.5L4.5 13v-2.5H3z" {...line} />
</svg>;

/** ⋯: the menu of a row. It has three points and no line. */
export const MoreSymbol = () => <svg {...symbol} width="16" height="16" fill="currentColor">
  <circle cx="3.5" cy="8" r="1.1" /><circle cx="8" cy="8" r="1.1" /><circle cx="12.5" cy="8" r="1.1" />
</svg>;

/** ↗: the jump to a place in another part of the workspace. */
export const OpenSymbol = () => <svg {...symbol} width="11" height="11">
  <path d="M5.5 4H12v6.5M12 4l-8 8" {...line} />
</svg>;

/** 上移: an arrow up. */
export const MoveUpSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M8 12.5v-9M4.5 7L8 3.5 11.5 7" {...line} />
</svg>;

/** 下移: an arrow down. */
export const MoveDownSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M8 3.5v9M4.5 9L8 12.5 11.5 9" {...line} />
</svg>;

/** A delete: a bin. */
export const DeleteSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M3 4.5h10M6.3 4.5V3h3.4v1.5M4.4 4.5l.6 8.5h6l.6-8.5" {...line} />
</svg>;

/** 在上方创建章: a plus above a line. */
export const CreateAboveSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M8 9.5V3.5M5 6.5h6M3 12.8h10" {...line} />
</svg>;

/** 在下方创建章: a plus below a line. */
export const CreateBelowSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M8 12.5v-6M5 9.5h6M3 3.2h10" {...line} />
</svg>;

/** 创建章: a page. */
export const ChapterSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M4 2.5h5l3 3v8H4zM9 2.5v3h3" {...line} />
</svg>;

/** 创建卷: a box with a lid. */
export const VolumeSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M2.5 5.5h11v7.5h-11zM4 3h8" {...line} />
</svg>;

/** 重命名: a pen. */
export const RenameSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M10.8 3.2l2 2L6 12l-2.6.6L4 10z" {...line} />
</svg>;

/** 全部项目: four squares. */
export const ProjectsSymbol = () => <svg {...symbol} width="15" height="15">
  <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" {...line} />
  <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" {...line} />
  <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" {...line} />
  <rect x="9" y="9" width="4.5" height="4.5" rx="1" {...line} />
</svg>;

/** The check in a selected checkbox. */
export const BoxCheckSymbol = () => <svg {...symbol} width="10" height="10">
  <path d={CHECK.path} {...line} />
</svg>;

/** The line in a checkbox of a group with only a part selected. */
export const BoxPartSymbol = () => <svg {...symbol} width="10" height="10">
  <path d="M4 8h8" {...line} />
</svg>;

/**
 * The symbol of the kind of a step of a Run, 14 px: a page for a Chapter read, the magnifier for a search of the
 * manuscript or of the Memory, the bookmark for a Memory read, the spark for a Skill, a globe for a web search, and a
 * window for a web page.
 */
export const StepSymbol = ({ kind }: { kind: ToolUseKind }) => {
  switch (kind) {
    case "chapter_read":
      return <svg {...symbol} width="14" height="14"><path d="M4 2.5h5l3 3v8H4zM9 2.5v3h3" {...line} /></svg>;
    case "keyword_search":
    case "hybrid_search":
    case "memory_search":
      return <svg {...symbol} viewBox="0 0 20 20" width="14" height="14">
        <circle cx="8" cy="8" r="5.5" {...line} /><path d="m12 12 5 5" {...line} />
      </svg>;
    case "memory_read":
      return <MemorySymbol size={14} />;
    case "skill_load":
      return <SkillSymbol />;
    case "web_search":
      return <svg {...symbol} width="14" height="14">
        <circle cx="8" cy="8" r="5.7" {...line} />
        <path d="M2.3 8h11.4M8 2.3c-1.7 1.5-2.5 3.4-2.5 5.7s.8 4.2 2.5 5.7c1.7-1.5 2.5-3.4 2.5-5.7S9.7 3.8 8 2.3z"
          {...line} />
      </svg>;
    case "web_fetch":
      return <svg {...symbol} width="14" height="14">
        <rect x="2.5" y="3.5" width="11" height="9" rx="1.8" {...line} /><path d="M2.5 6.5h11" {...line} />
      </svg>;
  }
};

/** The kind of a Tool Use. */
type ToolUseKind = ToolUseInspect["kind"];
