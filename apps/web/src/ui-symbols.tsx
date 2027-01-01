/** The symbols of the Web Client (docs/design/ui-standards.md), in the text colour of their control. */

import { CHECK, CROSS, line } from "./ui-symbols-dom.ts";

const symbol = { viewBox: "0 0 16 16", "aria-hidden": true, focusable: false } as const;

/** The return arrow of the send button. */
export const SendSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M13 3.6v3.6a2.3 2.3 0 0 1-2.3 2.3H3M6 6.4L2.9 9.5 6 12.6" {...line} />
</svg>;

/** The spark of a Skill. With `name`, the spark is an image with that name. */
export const SkillSymbol = ({ name, size = 12 }: { name?: string; size?: number }) => <svg {...symbol}
  {...name === undefined ? {} : { role: "img", "aria-label": name, "aria-hidden": undefined }} width={size} height={size}>
  <path d="M8 1.5l1.5 5 5 1.5-5 1.5-1.5 5-1.5-5-5-1.5 5-1.5z" fill="currentColor" />
</svg>;

/** The lines of a Selection Reference. */
export const ReferenceSymbol = () => <svg {...symbol} width="12" height="12">
  <path d="M3 4h10M3 8h10M3 12h6" {...line} />
</svg>;

/** The arrow from the old words of a replacement to the new ones. */
export const ToSymbol = () => <svg {...symbol} width="12" height="12">
  <path d="M2.5 8h11M9.7 4.2L13.5 8l-3.8 3.8" {...line} />
</svg>;

/** The arrow of 替换为, at the place of the search symbol. */
export const ReplaceSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M3.5 3.5v3.7a2 2 0 0 0 2 2h7M9.7 6.4l2.8 2.8-2.8 2.8" {...line} />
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

/** The lines of text of the settings section 正文. The step of a research result shows them at 14 px. */
export const TextLinesSymbol = ({ size = 16 }: { size?: number } = {}) => <svg {...symbol} width={size} height={size}>
  <path d="M3 3.5h10M3 8h10M3 12.5h6" {...line} />
</svg>;

/** The moon of the settings section 外观. */
export const AppearanceSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M13.2 9.7A5.6 5.6 0 0 1 6.3 2.8a5.6 5.6 0 1 0 6.9 6.9z" {...line} />
</svg>;

/** 外观: a drop of ink. The ink has the accent of the look (appearance-rows.css). */
export const DropSymbol = () => <svg {...symbol} width="17" height="17">
  <path className="look-accent" d="M3.37 9.29C4.87 9.58 6.4 10.03 8 9.4 9.53 8.8 11 8.53 12.44 8.58L12.7 10a4.7 4.7 0 0 1-9.4 0z"
    fill="currentColor" />
  <path d="M8 1.9C8 1.9 3.3 6.9 3.3 10a4.7 4.7 0 0 0 9.4 0C12.7 6.9 8 1.9 8 1.9z" {...line} />
</svg>;

/** The panel of the writing assistant, at the right of the window. */
export const PanelSymbol = () => <svg {...symbol} width="16" height="16">
  <rect x="2" y="3" width="12" height="10" rx="2" {...line} />
  <path d="M10 3v10" {...line} />
</svg>;

export const SearchSymbol = ({ size = 15 }: { size?: number } = {}) => <svg {...symbol} viewBox="0 0 20 20"
  width={size} height={size}>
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

/** Two arrows that point out: 专注模式. */
export const FocusModeSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M9.6 2.7h3.7v3.7M13.3 2.7 9.4 6.6M6.4 13.3H2.7V9.6M2.7 13.3l3.9-3.9" {...line} />
</svg>;

/** Two arrows that point in: 退出专注模式. */
export const LeaveFocusModeSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M9.4 2.9v3.7h3.7M9.4 6.6l3.9-3.9M6.6 13.1V9.4H2.9M6.6 9.4l-3.9 3.9" {...line} />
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

/** 移到其他卷: an arrow to a vertical line. */
export const MoveToVolumeSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M2 8h8.5M7.5 5l3 3-3 3M13.5 3.5v9" {...line} />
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
export const ChapterSymbol = ({ size = 15 }: { size?: number } = {}) => <svg {...symbol} width={size} height={size}>
  <path d="M4 2.5h5l3 3v8H4zM9 2.5v3h3" {...line} />
</svg>;

/** 创建卷: a box with a lid. */
export const VolumeSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M2.5 5.5h11v7.5h-11zM4 3h8" {...line} />
</svg>;

/** 重命名: a pen. The step of a change shows it at 14 px. */
export const RenameSymbol = ({ size = 15 }: { size?: number } = {}) => <svg {...symbol} width={size} height={size}>
  <path d="M10.8 3.2l2 2L6 12l-2.6.6L4 10z" {...line} />
</svg>;

/** 全部项目: four squares. */
export const ProjectsSymbol = () => <svg {...symbol} width="15" height="15">
  <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" {...line} />
  <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" {...line} />
  <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" {...line} />
  <rect x="9" y="9" width="4.5" height="4.5" rx="1" {...line} />
</svg>;

/** 撤销: an arrow that bends to the left. */
export const UndoSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M5.5 2 2.5 5l3 3 M2.5 5h7a4 4 0 0 1 0 8H6.5" {...line} />
</svg>;

/** 重做: an arrow that bends to the right. */
export const RedoSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M10.5 2l3 3-3 3 M13.5 5h-7a4 4 0 0 0 0 8h3" {...line} />
</svg>;

/** The check in a selected checkbox. */
export const BoxCheckSymbol = () => <svg {...symbol} width="10" height="10">
  <path d={CHECK.path} {...line} />
</svg>;

/** The line in a checkbox of a group with only a part selected. */
export const BoxPartSymbol = () => <svg {...symbol} width="10" height="10">
  <path d="M4 8h8" {...line} />
</svg>;

/** 网上搜索: a globe. */
export const GlobeSymbol = ({ size = 14 }: { size?: number } = {}) => <svg {...symbol} width={size} height={size}>
  <circle cx="8" cy="8" r="5.7" {...line} />
  <path d="M2.3 8h11.4M8 2.3c-1.7 1.5-2.5 3.4-2.5 5.7s.8 4.2 2.5 5.7c1.7-1.5 2.5-3.4 2.5-5.7S9.7 3.8 8 2.3z" {...line} />
</svg>;

/** 打开网页: a window. */
export const WindowSymbol = ({ size = 14 }: { size?: number } = {}) => <svg {...symbol} width={size} height={size}>
  <rect x="2.5" y="3.5" width="11" height="9" rx="1.8" {...line} /><path d="M2.5 6.5h11" {...line} />
</svg>;
