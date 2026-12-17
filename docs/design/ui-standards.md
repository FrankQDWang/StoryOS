# StoryOS UI standards

This file owns the look and the behaviour of each surface of the Protected Web Client. A new surface uses the values and the common parts below. A value or a part that is not here needs a decision of the author, and the same change adds it here.

The author approved the complete sample on 2026-12-17. The Git tag `evidence/ui-standards-samples-2026-12-17` keeps it in `docs/design/ui-standards-samples/`: open `sample.html` in a browser and click it. This text wins over the sample when they differ. The sample also has parts that this text does not have yet: the selection of an export, the first line of a paragraph, the memory page and the memory line of an answer, 重新生成, and a branch of a conversation. The specification that delivers such a part adds its rules here. The picture below is the approved tone and the approved form of a Proposal; the rules of this file replace its other details.

![Approved StoryOS three-column writing workspace](storyos-three-column-writing-workspace.png)

## Principles

- The page is quiet, literary, warm, and spacious. It is not an IDE dashboard.
- The page shows only what the author needs at that time. A control that has no effect at that time does not show.
- An action shows its result at the click ([ADR 0123](../adr/0123-show-an-action-of-the-author-at-the-click.md)).
- The author asks for a control before it exists. A surface has no switch, label, or status that the author did not approve.
- Technical receipts, JSON, identifiers, and debugging controls do not show.

## Base values

The values are CSS variables in one file, `apps/web/src/ui-base.css`. No other file has a raw colour, radius, text size, shadow, or font family. `scripts/verify-web-source-guards.sh` refuses one.

| Group | Variable | Value | Use |
| --- | --- | --- | --- |
| Text | `--ink` | `#23221e` | Titles, manuscript text, selected item |
| | `--ink-soft` | `#3f3d38` | Answers, Chapter names, menu rows, buttons |
| | `--muted` | `#77756e` | Explanations, times, states, group headings |
| | `--faint` | `#aaa7a0` | Placeholder, disabled, completed, empty checkbox |
| Line | `--line` | `#ece9e5` | Between columns and rows |
| | `--line-strong` | `#dfdcd7` | Border of the composer, a field, or a card part |
| Surface | `--canvas`, `--tree-panel`, `--assistant-panel` | `#fbfbfa`, `#f7f6f5`, `#f9f8f7` | The three columns |
| | `--surface` | `#ffffff` | Menu, card, composer |
| | `--fill` | `#f0eeea` | Hover, selected row, candidate, author message, field and button of a card |
| | `--fill-strong` | `#e9e6e1` | Hover of a filled button |
| Mark | `--mark` | `#f1e6c8` | Search match, landing mark |
| | `--selection` | `#e6ddcf` | Selected text in the manuscript |
| Accent | `--accent`, `--accent-hover` | `#c6623f`, `#b55635` | The send button and the main button of the export card, and nothing else |
| Scrim | `--scrim` | `rgba(35, 34, 30, .2)` | Behind a card or a drawer |

- **Radius:** 4 (checkbox, small mark), 6 (tree row, field in a row), 8 (button, menu row), 12 (menu, message bubble), 14 (composer), 16 (card), 50% (round mark). The state marks of 9 px keep their 2 px.
- **Text size:** 12 (explanation, time, state, group heading), 13 (interface), 14 (Chapter name, heading of a section), 17 (title of a card, name of a character), 20 (title of the home page). The manuscript has 16.5, and its Chapter title has `clamp(27px, 2.1vw, 32px)`.
- **Font:** the interface uses the system font for Latin letters and digits, then PingFang SC. Titles and the manuscript use Noto Serif SC, then Songti SC.
- **Shadow:** three: `--shadow-low` (composer), `--shadow-menu` (menu and small card), `--shadow-card` (card over the workspace). The values are those of the sample. A menu and a card have no border: the shadow has the hairline.

## Common parts

### Button and symbol button

- A button of a card is 30 px high (34 px in the foot of the export card), radius 8, `--fill`, with no border. The cancel button has no fill.
- A symbol button is 28 x 28 px, radius 8, with no border and no fill. The fill shows at hover and while its menu is open. Its name shows at hover and is its accessible name.
- Symbols are lines of one weight in the text colour, from one module. An emoji or a letter is not a symbol.
- Keyboard focus always shows.

### Menu

- A menu has `--surface`, radius 12, padding 5, and `--shadow-menu`. A row is 30 px high, radius 8, 13 px text in `--ink-soft`. The highlighted row (hover or keyboard) has `--fill`. The selected row has `--ink` and a check at the right, and no fill.
- A group heading has 12 px `--muted` text. A hairline separates groups. A row that deletes is alone in the last group.
- A menu opens beside its control, and the control stays marked while it is open. The page does not let a menu leave the window.
- Up, Down, Enter, and Esc work. A click beside the menu closes it. The focus goes back to the control.

### Card over the workspace

- A card has `--surface`, radius 16, `--shadow-card`, and `--scrim` behind it. Its title has the serif font. The workspace below stays mounted: the writing place, the composer draft, and a working AgentRun do not change.
- Esc, a click beside the card, or its cancel control closes it. Text that is not saved asks first, in a small card: what is not saved, 离开, 留下.
- The focus stays in the card, and goes back to the control that opened it.
- Only the content of a card scrolls. Its title and its foot stay in place.

### Scroll

- A list or a text that scrolls never touches a fixed element. 8 px stay free, then the text has a soft edge of 4 px, only while more text follows. The scrollbar stays clear.
- A list is as high as its rows, up to a limit that cuts a row, so that the author sees that more follows. A scroll at its end does not move the page.

### Delete and undo

- A delete that the author can take back acts at the click, with 撤销. A delete that cannot be taken back asks first.

### Landing mark

- Each jump to a text marks its target with `--mark`, which fades in 1.8 s.

## Workspace

- The workspace has three columns: the manuscript tree, the manuscript, and the writing assistant. The assistant column can collapse.
- The two dividers change the width. At hover, while dragging, and at keyboard focus, a divider is a 1 px `--ink` line over the full height, and the pointer is the column-resize pointer of the system. At a limit, the pointer has only the arrow that can still move. There is no handle on the line. The grab area is 11 px.
- The tree has 200 to 360 px. The assistant has 320 px to half of the window. The manuscript keeps 480 px or more. A double click gives the standard width, the arrow keys move 16 px, and the browser keeps the widths.

## Manuscript tree

- The top is one row of 40 px with a hairline, the same height as the top of the assistant. At the left is the Project title (serif 14 px, 600) with a small down arrow. At the right are the search symbol and the plus symbol.
- The Project title opens a menu: the Projects that are not archived (the open one has a check), 全部项目, and 重命名, which edits the title in its place (Enter or blur saves, Esc gives up). A cut title shows in full at hover.
- The plus opens 创建章, with the place in grey, for example 卷二末尾, and 创建卷.
- The search symbol (⌘⇧F) puts a search field in the row. The tree stays until the first letter; then the matches take its place. The search is always in the whole manuscript, and the group of the open Chapter is first, with 本章. It starts after a typing pause of 200 ms and not during an IME composition. Up, Down, and Enter open a match, and the matches stay. Esc or the cross gives the tree back. The line above the matches is N 章，N 处, or 没有找到“…”.
- A ⋯ button or a right click on a Chapter or a Volume opens its menu, 172 px wide, with the left edge on the ⋯ button, or at the pointer. The row stays marked.
- The bottom has the settings symbol and 导出稿件.

## Manuscript

- The status line below the manuscript has the character count at the right. It shows no 已保存. 保存中 shows only when a save takes longer than 5 s. 需要处理, 未保存, 正在打开本章…, 正在撤销…, and the sentence of a failed synchronization show as they occur.
- A short line for each paragraph stands at the right edge, longer for a small heading, at most 24 lines; the line of the current place is `--ink`. Hover opens a card of 232 px with the first words of each paragraph, and a click goes there. The card has at most 372 px, then it scrolls. The scrollbar is a 4 px thumb that shows while the pointer is in the editor or while it scrolls.
- Selected text opens a card of 272 px below the selection, or above it when there is no room: 正文 and 小标题 with the character count; 添加到对话; the Skills; and the field 让助手怎么改这段…, where Enter sends at once with the Selection Reference. A Skill puts the Selection Reference and the Skill in the composer, and the author sends.
- A handle of six points shows at the left of a paragraph at hover. Its menu has 改成小标题 (or 改成正文), 上移, 下移, 添加到对话, and 删除段落 alone in the last group. Each existing key shows at the right of its row. A candidate has no handle.
- The manuscript is plain text, so no surface has bold, italic, colour, or a link.

## Proposal

- A candidate shows directly after the paragraph that it changes, on `--fill` with a thin vertical line. Its changed words are underlined. The author can edit it before the decision. 接受 and 拒绝 are below it.
- A candidate has no visible label. There is no diff view, no persistent tracked change, and no control for the whole set. On an `atomic` Proposal, the action of one part applies to all of its parts (ADR 0071).
- In the conversation, the answer has the sentence 这次修改涉及 N 个章节、M 处文字，具体建议在下方。, one row for each location (章 · 第N处修改 ↗ and the reason in grey), and 回到原来的章节. No other list or bar of open changes exists.

## Writing assistant

- The top is one row of 40 px: the title 写作助手, then the plus (新对话), the clock (历史对话), and the panel symbol. 历史对话 is a menu with relative times.
- A message of the author is a bubble at the right: width by its text, at most 85% of the column, radius 12, `--fill`, padding 8 x 14. Its labels are above it: grey 12 px text with a line symbol for a Selection Reference and the spark for a Skill, with no frame. A steering input is the same bubble. An answer has no bubble.
- The question stays at the top while its long answer scrolls.
- The steps of a settled answer are one line above it, 做了 N 步, which opens the list.
- Below an answer are 复制 (a check for 1.5 s) and the relative time, with the full time at hover. They always show on the newest answer, and at hover or focus on an earlier one. Their place is kept.

### Composer

- The composer is `--surface` with a `--line-strong` border, radius 14, and `--shadow-low`. The scroll rule above is the edge between it and the conversation, and nothing stands between them.
- The bottom row has, from the right: the send button, then the model button. The send button is 28 x 28 px, radius 8, `--accent`, with a white return arrow. It shows only when the author can send. When it shows, the model button moves to the left in 160 ms.
- While the assistant works, a rounded `--ink` square of 12 px takes the place of the send button. It stops the work. When the input has text, the arrow shows in its place. No other stop or pause control exists.
- The model button has the model name in `--ink-soft` and the effort in `--muted`. Its menu is 232 px wide, 6 px above the button, with its right edge 8 px inside the composer. It has the groups 模型 and 思考强度, and a grey note at each effort: 关闭 最快, 低 较快, 中 默认, 高 想得更久.
- The Skill list has the width of the composer and the heading 技能. Each row has the spark and the Chinese name of the Skill, which is the text of its description before the first ：. Without such a text, the row has the name of the Skill.

## Export card

- 导出稿件 opens a card of 420 px. Its first choice is 全部稿件, with the counts of Volumes and Chapters. The foot has 取消 and 导出 in `--accent`.
- One click of 导出 shows 正在导出… on the button, the download starts, and the card closes. The file name is the Project title. A failure stays in the card: 这次没有导出成功。 and 重试. A closed card starts no download. The page never shows the exported text.

## Settings card

- The settings are a card of 920 x 680 px, at least 40 px from each window edge, with one size for all sections. The row at the top has 项目设置 and a cross. At the left is a navigation of 196 px with rows of 34 px: 项目指令, 记忆, 人物. At the right is the section.
- A section has a heading, one grey sentence, and rows with a hairline between them. The control of a row is at its right. A field has `--fill` and no border.
- A link to a source closes the card and opens the Chapter or the Conversation with no page load. The address `/projects/{id}/settings` opens the workspace with the card open.
- A close while a save waits closes at the click. After a failure, the card opens again at that section with its sentence.

## Other pages

The home page, the page of a deleted Project, the recovery panels, the Subrun drawer, and the question before a Project Deletion use the base values and the common parts. Their content does not change.
