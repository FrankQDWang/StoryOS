/** The symbols of the Web Client (docs/design/ui-standards.md). Each one uses the text colour of its control. */

const symbol = { viewBox: "0 0 16 16", "aria-hidden": true, focusable: false } as const;

/** The return arrow of the send button. */
export const SendSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M13 3.6v3.6a2.3 2.3 0 0 1-2.3 2.3H3M6 6.4L2.9 9.5 6 12.6" fill="none" stroke="currentColor"
    strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
</svg>;

/** The spark of a Skill. With `name`, the spark is an image with that name. */
export const SkillSymbol = ({ name }: { name?: string }) => <svg {...symbol}
  {...name === undefined ? {} : { role: "img", "aria-label": name, "aria-hidden": undefined }} width="12" height="12">
  <path d="M8 1.5l1.5 5 5 1.5-5 1.5-1.5 5-1.5-5-5-1.5 5-1.5z" fill="currentColor" />
</svg>;

/** The lines of a Selection Reference. */
export const ReferenceSymbol = () => <svg {...symbol} width="12" height="12">
  <path d="M3 4h10M3 8h10M3 12h6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
</svg>;

export const ClockSymbol = () => <svg {...symbol} width="16" height="16">
  <circle cx="8" cy="8" r="5.7" fill="none" stroke="currentColor" strokeWidth="1.3" />
  <path d="M8 4.8V8l2.2 1.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"
    strokeLinejoin="round" />
</svg>;

export const RemoveSymbol = () => <svg {...symbol} width="10" height="10">
  <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
</svg>;

export const CheckSymbol = () => <svg {...symbol} width="12" height="12">
  <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"
    strokeLinejoin="round" />
</svg>;

export const SettingsSymbol = () => <svg viewBox="0 0 20 20" aria-hidden="true">
  <circle cx="10" cy="10" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
  <path d="M10 2.5v2.2M10 15.3v2.2M2.5 10h2.2M15.3 10h2.2M4.7 4.7l1.6 1.6M13.7 13.7l1.6 1.6M4.7 15.3l1.6-1.6M13.7 6.3l1.6-1.6"
    fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  <circle cx="10" cy="10" r="5.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
</svg>;

export const DownloadSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M8 2.5v7.6M5 7.3l3 3 3-3M3 13h10" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"
    strokeLinejoin="round" />
</svg>;

/** The symbols of the items of the settings navigation: 项目指令, 记忆, and 人物. */
const settingsLine = { fill: "none", stroke: "currentColor", strokeWidth: 1.3, strokeLinecap: "round",
  strokeLinejoin: "round" } as const;

export const InstructionSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M4 2.5h5.5L12 5v8.5H4z M6 7.5h4M6 10h4" {...settingsLine} />
</svg>;

export const MemorySymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M4.5 2.5h7v11L8 10.8l-3.5 2.7z" {...settingsLine} />
</svg>;

export const CharacterSymbol = () => <svg {...symbol} width="16" height="16">
  <circle cx="8" cy="5.3" r="2.6" {...settingsLine} />
  <path d="M3 13.3c.5-2.7 2.5-4 5-4s4.5 1.3 5 4" {...settingsLine} />
</svg>;

/** The panel of the writing assistant, at the right of the window. */
export const PanelSymbol = () => <svg {...symbol} width="16" height="16">
  <rect x="2" y="3" width="12" height="10" rx="2" fill="none" stroke="currentColor" strokeWidth="1.3" />
  <path d="M10 3v10" fill="none" stroke="currentColor" strokeWidth="1.3" />
</svg>;

export const SearchSymbol = () => <svg viewBox="0 0 20 20" aria-hidden="true">
  <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" />
  <path d="m12 12 5 5" stroke="currentColor" />
</svg>;

export const DownSymbol = () => <svg {...symbol} width="10" height="10">
  <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"
    strokeLinejoin="round" />
</svg>;

export const PlusSymbol = () => <svg {...symbol} width="14" height="14">
  <path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
</svg>;

/** The cross that closes a card. */
export const CloseSymbol = () => <svg {...symbol} width="14" height="14">
  <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
</svg>;

/** Two sheets, one over the other: 复制. */
export const CopySymbol = () => <svg {...symbol} width="16" height="16">
  <rect x="5.5" y="5.5" width="8" height="8" rx="1.8" fill="none" stroke="currentColor" strokeWidth="1.3" />
  <path d="M10.5 5.5V4.3a1.8 1.8 0 0 0-1.8-1.8H4.3a1.8 1.8 0 0 0-1.8 1.8v4.4a1.8 1.8 0 0 0 1.8 1.8h1.2" fill="none"
    stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
</svg>;

/** The check that takes the place of the copy symbol after a copy. */
export const CopiedSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M3 8.6l3.3 3.2L13 4.6" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"
    strokeLinejoin="round" />
</svg>;

/** The arrow of a fold. It turns down when the fold is open. */
export const FoldSymbol = () => <svg {...symbol} width="11" height="11">
  <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"
    strokeLinejoin="round" />
</svg>;

/** 正文: the kind of a paragraph. */
export const BodyTextSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M3.5 4V3h9v1M8 3v10M6.2 13h3.6" fill="none" stroke="currentColor" strokeWidth="1.3"
    strokeLinecap="round" strokeLinejoin="round" />
</svg>;

/** 小标题: the kind of a small heading. */
export const HeadingSymbol = () => <svg {...symbol} width="16" height="16">
  <path d="M4 3v10M12 3v10M4 8h8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
</svg>;

/** The handle of a paragraph: six points. */
export const HandleSymbol = () => <svg {...symbol} width="16" height="16">
  {[4, 8, 12].flatMap((y) => [6, 10].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.2" fill="currentColor" />))}
</svg>;

/** 添加到对话: a speech bubble. */
export const ConversationSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M3 3.5h10v7H7.5L4.5 13v-2.5H3z" fill="none" stroke="currentColor" strokeWidth="1.3"
    strokeLinejoin="round" />
</svg>;

/** 上移: an arrow up. */
export const MoveUpSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M8 12.5v-9M4.5 7L8 3.5 11.5 7" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"
    strokeLinejoin="round" />
</svg>;

/** 下移: an arrow down. */
export const MoveDownSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M8 3.5v9M4.5 9L8 12.5 11.5 9" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round"
    strokeLinejoin="round" />
</svg>;

/** A delete: a bin. */
export const DeleteSymbol = () => <svg {...symbol} width="15" height="15">
  <path d="M3 4.5h10M6.3 4.5V3h3.4v1.5M4.4 4.5l.6 8.5h6l.6-8.5" fill="none" stroke="currentColor" strokeWidth="1.3"
    strokeLinecap="round" strokeLinejoin="round" />
</svg>;
