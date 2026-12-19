# StoryOS UI standards

This file owns the look and the behaviour of each surface of the Protected Web Client. A new surface uses the values and the common parts below. A value or a part that is not here needs a decision of the author, and the same change adds it here.

The author approved the complete sample on 2026-12-17. The Git tag `evidence/ui-standards-samples-2026-12-17` keeps it in `docs/design/ui-standards-samples/`: open `sample.html` in a browser and click it. This text wins over the sample when they differ. The sample also has a part that this text does not have yet: a branch of a conversation. The specification that delivers it adds its rules here. The picture below is the approved tone and the approved form of a Proposal; the rules of this file replace its other details.

![Approved StoryOS three-column writing workspace](storyos-three-column-writing-workspace.png)

## Principles

- The page is quiet, literary, warm, and spacious. It is not an IDE dashboard.
- The page shows only what the author needs at that time. A control that has no effect at that time does not show. A button with a fixed place, such as a button of a card, stays and is disabled, and so does a row of a menu ("Menu").
- An action shows its result at the click ([ADR 0123](../adr/0123-show-an-action-of-the-author-at-the-click.md)).
- The author asks for a control before it exists. A surface has no switch, label, or status that the author did not approve.
- Technical receipts, JSON, identifiers, and debugging controls do not show.

## Base values

The values are CSS variables in one file, `apps/web/src/ui-base.css`. No other file has a raw colour, radius, text size, shadow, font family, or filter, and a property takes only the variables of its group. A style in TS or TSX sets only a place or a size, and an HTML file has no style. `scripts/verify-web-source-guards.sh` refuses each other form. The palette has 13 colours (text, line, surface, mark, and accent). The four others are states of them: `--fill-strong`, `--selection`, `--accent-hover`, and `--scrim`.

| Group | Variable | Value | Use |
| --- | --- | --- | --- |
| Text | `--ink` | `#23221e` | Titles, manuscript text, selected item |
| | `--ink-soft` | `#3f3d38` | Answers, menu rows, buttons |
| | `--muted` | `#77756e` | Explanations, times, states, group headings, Chapter names |
| | `--faint` | `#aaa7a0` | Placeholder, disabled, completed, empty checkbox |
| Line | `--line` | `#ece9e5` | Between columns and rows |
| | `--line-strong` | `#dfdcd7` | Border of the composer, a field, or a card part |
| Surface | `--canvas`, `--tree-panel`, `--assistant-panel` | `#fbfbfa`, `#f7f6f5`, `#f9f8f7` | The three columns |
| | `--surface` | `#ffffff` | Menu, card, composer |
| | `--fill` | `#f0eeea` | Hover, selected row, candidate, author message, field and button of a card |
| | `--fill-strong` | `#e9e6e1` | Hover of a filled button |
| Mark | `--mark` | `#f1e6c8` | Search match, landing mark |
| | `--selection` | `#e6ddcf` | Selected text in the manuscript, the pair of a change mark |
| Accent | `--accent`, `--accent-hover` | `#c6623f`, `#b55635` | The send button and the main button of the export card, and nothing else |
| Scrim | `--scrim` | `rgba(35, 34, 30, .2)` | Behind a card or a drawer |

| Group | Variable | Value | Use |
| --- | --- | --- | --- |
| Radius | `--radius-4` | `4px` | Checkbox, small mark, the stop square |
| | `--radius-6` | `6px` | Tree row, field in a row |
| | `--radius-8` | `8px` | Button, menu row |
| | `--radius-12` | `12px` | Menu, message bubble |
| | `--radius-14` | `14px` | Composer |
| | `--radius-16` | `16px` | Card |
| | `--radius-round` | `50%` | Round mark |
| | `--radius-mark` | `2px` | The state marks of 9 px |
| Text size | `--text-12` | `12px` | Explanation, time, state, group heading |
| | `--text-13` | `13px` | Interface, Chapter name, the grey sentence below a heading |
| | `--text-14` | `14px` | Heading of a section |
| | `--text-17` | `17px` | Title of a card, name of a character |
| | `--text-20` | `20px` | Title of the home page |
| | `--text-manuscript` | `16.5px` | The manuscript |
| | `--text-manuscript-heading` | `18px` | 小标题 of the manuscript |
| | `--text-chapter-title` | `clamp(27px, 2.1vw, 32px)` | Chapter title of the manuscript |
| Font | `--font-ui` | `-apple-system, BlinkMacSystemFont, system-ui, "PingFang SC", "Noto Sans SC", sans-serif` | The interface: the system font for Latin letters and digits, then PingFang SC |
| | `--font-serif` | `"Noto Serif SC", "Songti SC", serif` | Titles and the manuscript |
| Shadow | `--shadow-low` | `0 1px 2px rgba(54, 51, 46, .04), 0 3px 10px rgba(54, 51, 46, .05)` | Composer, the pressed button of a choice |
| | `--shadow-menu` | `0 0 0 1px rgba(54, 51, 46, .09), 0 2px 5px rgba(54, 51, 46, .04), 0 10px 28px rgba(54, 51, 46, .11)` | Menu and small card |
| | `--shadow-card` | `0 0 0 1px rgba(54, 51, 46, .07), 0 4px 12px rgba(54, 51, 46, .06), 0 24px 64px rgba(54, 51, 46, .18)` | Card over the workspace |

- The two tables are the closed list of `ui-base.css`. `scripts/verify-web-style-values.py` compares them, and its error names the line to change.
- An earlier text size goes to the nearest one of its use: 11 to 12, 15 to 14, 16 to 17.
- A menu and a card have no border: the first layer of their shadow is the hairline.

## Common parts

### Button, symbol, and symbol button

- A button of a card is 30 px high (34 px in the foot of the export card, 28 px for 撤销 in the foot of a list of the memory page), radius 8, `--fill`, with no border. The cancel button has no fill.
- A disabled control has `--faint` text and keeps its fill. An opacity only hides or shows a part, such as the ⋯ of a row: each property whose name ends in `opacity` is 0 or 1, and the guard refuses each other value. 导出 keeps `--accent` while it shows 正在导出…. The grey 导出 of an empty selection is the one exception: it has `--fill` and `--faint`, because `--faint` text on `--accent` cannot be read.
- A symbol button is 28 x 28 px, radius 8, with no border and no fill. The fill shows at hover and while its menu is open. Its name shows at hover and is its accessible name. The one exception is the two arrows of the version switch of an answer: they are 20 px wide, so that the counter stays near them (see "Writing assistant").
- The name shows 350 ms after the pointer enters the button, 5 px below it, or 5 px above it when the window has no room below, and inside the window: 12 px `--surface` text on `--ink-soft`, radius 6. It shows only while the button is enabled, under the pointer, and has no open menu. A scroll and Esc remove it. In a modal card, it is in the card. The send button, the stop square, the remove buttons of the chips, 项目设置, and each ⋯ button show their name in the same way (`symbol-button.tsx`).
- Symbols are lines in the text colour, from two modules with one set of line values: `ui-symbols.tsx` for React, and `ui-symbols-dom.ts` for the ✓ and × that the editor draws outside React. Each line shows 1.3 px wide at each size of its symbol. An emoji or a letter is not a symbol. ⋯ (three points), ↗, ✓, ×, and the arrow of a Volume are symbols.
- Keyboard focus always shows.

### Menu

- A menu has `--surface`, radius 12, padding 5, and `--shadow-menu`. A row is 30 px high, radius 8, 13 px text in `--ink-soft`. The highlighted row (hover or keyboard) has `--fill`. The selected row has `--ink` and a check at the right, and no fill. A row that is alone in its choice, as 首行空两格, has the same check while it is on; a screen reader reads it as a check box, and the keyboard highlight does not start on it. The symbol of a row has a box of 15 px, so the labels of the rows with a symbol start on one line.
- A group heading has 12 px `--muted` text. A hairline separates groups. A row that deletes is alone in the last group.
- A sentence about the rows, for example the state of a read, is a status line after the rows of its group in `--muted`, and not a row.
- A menu opens beside its control, and the control stays marked while it is open. The page does not let a menu leave the window.
- Each row stays. A row whose action has no effect at that time, or that names a part the author cannot change now, is disabled with the one disabled look, and its key does nothing.
- Up, Down, Enter, and Esc work. Esc closes only the menu, and not a card or a drawer around it. A click beside the menu closes it.
- A menu of a control, as a ⋯: a scroll that moves the control, or a hide of the control, closes it, and at a resize of the window it moves with its control, so a menu acts only on the row beside it. After a choice or Esc, the focus goes back to the control, but a row that opens a field, as 重命名, gives it to the field, and a link row keeps the menu until its page load.
- A menu at the pointer of a right click: a scroll that moves its row, a hide of the row, and a resize of the window close it. After a choice or Esc, the focus goes to the ⋯ of its row, with the same two exceptions.
- A menu of a text field, as the Skills of the composer: it moves with its field at a scroll and at a resize, a hide of the field closes it, and the field keeps the focus.
- The paragraph menu: it moves with its paragraph at a scroll and at a resize, and it closes when its paragraph leaves the view. After a choice or Esc, the editor gets the focus.

### Card over the workspace

- A card has `--surface`, radius 16, `--shadow-card`, and `--scrim` behind it. Its title has the serif font. The workspace below stays mounted: the writing place, the composer draft, and a working AgentRun do not change.
- Esc, a click beside the card, or its cancel control closes it. Text whose save did not start asks first, in a small card: what is not saved, 离开, 留下.
- The focus stays in the card, and goes back to the control that opened it.
- Only the content of a card scrolls. Its title and its foot stay in place.

### Choice

- A choice of two or more values is a group of buttons on `--fill`, with 2 px free around them and radius 8 (`--radius-8`). A button is 28 px high, with 14 px free at each side and radius 6 (`--radius-6`), and its text has `--ink-soft`. The pressed button has `--surface`, `--ink`, and `--shadow-low`, also at hover (`settings.css`).

### Scroll

- A list or a text that scrolls never touches a fixed element. 8 px stay free, then the text has a soft edge of 4 px in the colour of its ground, only while more text follows. The scrollbar stays clear. A menu, a card, the tree, the matches of the search, the conversation, the chips of the composer, the Subrun drawer, and the text of the notice of Arrival Input use the one soft edge of `scroll.css`. Two bands are the exceptions: the band of the question at the top of the conversation, and the Volume row of the export list. The text scrolls under the band, and the band has no end, so the band has its own edge of 4 px below it, from the panel colour to transparent.
- A list is as high as its rows, up to a limit that cuts a row, so that the author sees that more follows. A scroll at its end does not move the page.

### Landing mark

- Each jump to a text that the editor shows marks its target with `--mark`, which fades in 1.8 s (the focus at the open of a Chapter, "Manuscript"). A jump to a candidate marks the candidate one time.

## Workspace

- The workspace has three columns: the manuscript tree, the manuscript, and the writing assistant. The assistant column can collapse to a rail of 44 px, and the manuscript then has 560 px or more. A collapse does not change the manuscript, a Proposal, or a draft. The Subrun drawer has the width of the assistant column.
- The two dividers change the width. At hover, while dragging, and at keyboard focus, a divider is a 1 px `--ink` line over the full height, and the pointer is the column-resize pointer of the system. At a limit, the pointer has only the arrow that can still move. There is no handle on the line. The grab area is 11 px.
- The tree has 200 to 360 px. The assistant has 320 px to half of the window. The manuscript keeps 480 px or more. The standard widths are `clamp(220px, 17.5vw, 268px)` and `clamp(340px, 27.1vw, 404px)`; a double click gives the standard width, the arrow keys move 16 px, and the browser keeps the widths. The smallest workspace is 1000 px wide: a narrower window scrolls sideways. When the window becomes smaller, the assistant gives its width first, then the tree, down to their limits.

## Manuscript tree

- Volumes open and close, and the open Chapter is visibly selected. A long Chapter title is on one line with an ellipsis, and the ⋯ of its row keeps its place. A cut title of a Chapter, of a Volume, and of the Chapter of a match shows in full at hover.
- The top is one row of 40 px with a hairline, the same height as the top of the assistant. At the left is the Project title (serif 14 px, 600) with a small down arrow. At the right are the search symbol and the plus symbol.
- The Project title opens a menu: the Projects that are not archived (the open one has a check), 全部项目, and 重命名, which edits the title in its place (Enter or blur saves, Esc gives up). A cut title shows in full at hover.
- The plus opens 创建章, with the place in grey, for example 卷二末尾, and 创建卷.
- The search symbol (⌘⇧F) puts a search field in the row. The tree stays until the first answer; then the matches take its place. The search is always in the whole manuscript, and the group of the open Chapter is first, with 本章. It starts after a typing pause of 200 ms and not during an IME composition. Up and Down move the highlight. Enter and a click open a match of the text in the field, and the matches stay. The editor selects the match by the rule of the focus at the open of a Chapter ("Manuscript"). Esc in the search field or the cross gives the tree back. ⌘⇧F does nothing in a field of the tree. When the matches come, a menu of the tree closes, and a field of the tree keeps its text. The line above the matches is N 章，N 处; 至少 N 处 when the answer has only a part of the matches; or 没有找到“…”.
- A ⋯ button or a right click on a Chapter or a Volume opens its menu, 172 px wide, with the left edge on the ⋯ button, or at the pointer. The row stays marked. Each row of the menus of the tree has the line symbol of the sample: 在上方创建章 and 在下方创建章 a plus above or below a line, 创建章 a page, 创建卷 a box, 重命名 a pen, 上移 and 下移 arrows, a delete a bin, and 全部项目 four squares.
- The bottom has the settings symbol and 导出稿件.

## Manuscript

- Each caret or selection that the editor takes when a Chapter opens has one rule, for example of a match of the search, the location of a Proposal, a source link of the settings card, the hand-over of an Arriving Chapter, the caret of an accepted candidate, a new Chapter, and a new Project: the editor takes it, with the focus, only when the focus of the page is free, in the editor, or still on the element that had it at the choice. A later key or press of the author ends the jump of a match, of a location, or of a source link: the Chapter opens, and the focus and the selection stay where the author is. A jump that the author ended, or whose focus the editor cannot take, shows nothing: no caret, no scroll, no landing mark, and no focused look of its candidate. A jump that landed keeps its mark.
- A sentence above the manuscript, for example 无法删除章节。 or the wait for a Chapter switch, is 12 px `--muted` text at the left edge of the manuscript text, in the free place above the title. The text does not move when it comes or goes.
- The status line below the manuscript has the character count at the right. It shows no 已保存. 保存中 shows only when the state stays `saving` for 5 s with no applied save, also of a candidate. 需要处理, 未保存, 正在打开本章…, 正在撤销…, and the sentence of a failed synchronization show as they occur.
- A short line for each paragraph that the text shows (also from the click of 接受) stands at the right edge, longer for a small heading, at most 24 lines: the small headings first, then paragraphs at equal steps. An empty paragraph has no line. The line of the current place is `--ink`. Hover opens a card of 232 px with the first words of each paragraph that has text, and a click goes there. The card has at most 372 px, then it scrolls. The scrollbar is a 4 px thumb that shows while the pointer is in the editor or while it scrolls.
- Selected text opens a card of 272 px below the selection, or above it when there is no room: 正文 and 小标题, a divider, 首行空两格 and 顶格, with the character count; 添加到对话; the Skills; and the field 让助手怎么改这段…, where Enter sends at once with the Selection Reference. 正文, 小标题, 首行空两格, and 顶格 show only for a selection in one paragraph or small heading, because one press is one edit and one Undo step; a selection in a candidate, over several Blocks, or in a paragraph with an open candidate has the count only. In a small heading, 首行空两格 and 顶格 are disabled. A Skill puts the Selection Reference and the Skill in the composer, and the author sends.
- The card shows at the end of a press and after a keyboard selection, not during a drag, and it takes no focus. Tab from the selection goes into it, and Shift+Tab goes back. The send of the field goes by the composer, and the draft of the composer stays. When the card closes with text in its field, the text and its references go into the composer, so no text is lost. An action of the card whose result is in the assistant opens the collapsed panel.
- A handle of six points shows at the left of a paragraph at hover, and ⌘/ opens its menu from the caret. The menu of 204 px has the heading 正文 · N 字 (or 小标题 · N 字) and four groups, each row with its symbol: 改成小标题 (or 改成正文) and, for a paragraph only, 首行空两格; 上移 and 下移; 添加到对话; and 删除段落 alone in the last group. Each existing key shows at the right of its row. While the menu is open, its paragraph is on `--fill` with the radius 8, 6 px past its text at each side, and the text does not move. Its rows with no effect ("Menu") are an edit that changes nothing, an edit that names a paragraph with an open candidate, and 添加到对话 when the draft cannot take the paragraph. Each paragraph and small heading has a handle, and a candidate has none. 首行空两格 is one row with the check of the menu ("Menu") while the paragraph shows indented, and a press changes the paragraph to the other form. A screen reader reads it as a check box.
- The first line of a paragraph is indented by two characters (首行空两格) or flush (顶格). A paragraph shows its own first line, or else the default of the Project. A small heading is always flush. A candidate shows the first line of its Block, and a new paragraph of Enter has no first line of its own. Backspace at the start of an indented paragraph makes it flush, and a second Backspace joins it as before. Tab at the start of a flush paragraph makes it indented. Each change of the first line is one edit and one Undo step. The lines at the right edge and the character count do not change with the first line.
- The manuscript is plain text, so it has no bold, italic, colour, or link. An answer of the assistant shows the emphasis of its text, and the settings card has links to the sources of the Memory Entries.

## Proposal

- A candidate shows directly after the paragraph that it changes, on `--fill` with a thin vertical line, and 接受 and 拒绝 are below it. Each candidate is editable in its place before the decision. The same editor shows the candidates of all Chapters. A candidate that has a conflict or is not valid shows only the actions and the sentence of its state.
- Its new words are underlined, and a tick shows where words went away with no replacement. A candidate for an empty paragraph, or with almost only new text, has no mark (S10-REQ-004). A removal shows its paragraph in grey with a line through it, and the sentence 建议删除这一段 (ADR 0116).
- A paragraph or small heading with an open candidate takes no input (ADR 0125): a letter, Enter, Backspace, Delete, each delete key with a modifier, a paste, a cut, a drop, an IME composition, or a selection that touches it changes nothing, moves no selection, writes no clipboard, and sends nothing. The card then shows 请先接受或拒绝。 in one line of 12 px `--muted` text in `--font-ui` at the end of the row of its actions, also on a removal card. The sentence does not move the manuscript text and stays while the candidate is open. A screen reader gets it one time for each card. The candidate text takes input as before.
- When the Server refuses an edit of such a paragraph because the tab sent it before it read the candidate (ADR 0135), the tab opens again with no sentence and no 需要处理: the paragraph shows its saved text and the card, the editor takes input in the other paragraphs, and their input is saved. The text of the tab for that paragraph shows in 本地恢复内容 with the line 正文修改 · 这段有待处理的建议，未写入正文, in the form of the other rows, and the author can copy it. When the tab also made, removed, moved, or retyped a paragraph, the tab shows the saved text of each paragraph, and each run of adjacent changed paragraphs has such a row. A Proposal that is not a Block edit, for example a Reversal Proposal, has a card at the paragraph of each pending Operation. Each paragraph and small heading of its Chapter takes no input as above, and a paragraph with no card shows the sentence on the card of the first pending Operation.
- A candidate has no visible label. There is no diff view, no persistent tracked change, and no control for the whole set. On an `atomic` Proposal, the action of one part applies to all of its parts (ADR 0071). A decided candidate becomes ordinary text or goes away, with no status row.
- In the conversation, the answer has the sentence 这次修改涉及 N 个章节、M 处文字，具体建议在下方。, one row for each location (章 · 第N处修改 ↗ and the reason in grey; a refused location has only its sentence; a location whose Proposal is not open has no ↗ and starts no jump), and 回到原来的章节. The manuscript shows no candidate of a Proposal that is not open. No other list or bar of open changes exists.

## Writing assistant

- The top is one row of 40 px: the title 写作助手, then the plus (新对话), the clock (历史对话), and the panel symbol. 历史对话 is a menu with relative times.
- A message of the author is a bubble at the right: width by its text, at most 85% of the column, radius 12, `--fill`, padding 8 x 14. Its labels are above it: grey 12 px text with a line symbol for a Selection Reference and the spark for a Skill, with no frame. The two symbols have the same size and the same space before the text. A steering input is the same bubble. An answer has no bubble.
- The question stays at the top while its answer scrolls under it: a copy of its bubble, at most 3 lines, on a band of the panel colour with its edge of 4 px below it (see "Scroll"). The copy shows when the top of the bubble goes 10 px from the top of the view, so at that time it covers only the bubble. The next message of the author in the exchange, with its labels, or the end of the exchange, whichever comes first, pushes it up. After a steering input goes up, the steering input is at the top. A steering input that comes in goes to the place of the copy, so its text does not move when the copy takes it. The band takes a press, and the wheel scrolls the conversation. A screen reader reads the message in its bubble only.
- The steps of a settled answer are one line above it, 做了 N 步 in grey 12 px text, which opens the list with a click or the keyboard. N is the number of the lines of the list, so a step that the memory line has does not count (ADR 0119, ADR 0124, ADR 0131). While the assistant works, the steps, the plan, and the Run Preview show as they occur. A failure sentence is never in the fold.
- The panel shows one path of the Conversation, and it follows only the last Run of that path ([ADR 0137](../adr/0137-store-the-run-before-each-run-of-the-author-and-read-a-conversation-by-its-path.md)). The next message and a steering input name that Run. When the Server tells that the Run got a following turn, the panel reads the Conversation again, shows the newest path, and says 这段对话有了新的消息，已显示最新内容。 (with 你的消息已放回输入框。 for a message, which goes back into the input). A reload shows the version that the panel showed.
- Below a turn is its row: 复制 (a check for 1.5 s), 重新生成, the version switch, and the relative time, with the full time at hover, in this order on 28 px. A turn with an answer, the last turn of the shown path when its Run is settled, and a turn with more than one version have the row. The row of the last turn always shows; the row of an earlier turn shows at hover or focus. Their place is kept. The time moves once a minute, and a screen reader does not announce the change. 复制 copies the text of the shown version as the page shows it: each result, with the marker of each list item, and no step, Skill line, location row, or memory line. A refused copy removes the check and shows 没能复制，请选中文字后手动复制。 in the row of its turn, which stays visible until the next press. Only the last press decides. A failure sentence, and a stopped Run with only steps, is not an answer, so it has no 复制.
- 重新生成 shows only on the last turn of the shown path, when its Run is settled and is a Run of the shown Conversation, also for a refused or a cancelled Run, and only when a press can start: the composer can send now or after the save. It does not show while a Run works or a send waits. A press takes the waits of a send (the save, the commands of the settings card, the Challenge) and the effort that the composer shows. At the click, the turn shows the new version as a Run that works, the counter shows the new count, and each open candidate of a Block edit of a version of the turn leaves the manuscript. Its paragraph takes no input until the answer of the read after the outcome, because the Server counts its Proposal until the admission. At each outcome the editor reads the Proposals of the Chapter again. The candidates stay away until that read answers, and then only the closure that the Server gives decides: a closed Proposal has no candidate, and an open one shows its candidate again, also after a reload.
- The outcome of a 重新生成 that does not admit a Run: a 409 that tells that the Run got a following turn shows the newest path with 这段对话有了新的消息，已显示最新内容。. Each other refusal shows the earlier version and its candidates again, with 这一轮是在另一章提问的，请回到那一章后再重新生成。 for a turn of another Chapter, 这一轮引用的段落已经改过，无法重新生成。请重新选中后发一条新消息。 for a changed paragraph, 写作助手当前不可用。你仍可以直接写作。 when the assistance is not available, and else 没能重新生成，请稍后再试。. A command with no answer starts the search for its Run in the open page or after a reload: a found Run shows as the new version, and when the search finds none or stops, the earlier version shows again at once with 没能重新生成，请稍后再试。, also when the read of its path fails. A press that waits for a save that fails shows the earlier version with that sentence.
- A turn with more than one version shows `‹ n/m ›` with tabular figures between 上一版 and 下一版, 12 px arrows on 20 px. A screen reader reads the counter as 第 n 版，共 m 版. At an end, the arrow is off, and both arrows are off while a send or a Run of the panel works. At a press, the counter shows the new number, and the answer of the turn and the turns after it give way to 正在读取结果… until the read of the path through that version; the last press decides. A failed read shows the earlier view with 无法切换到这个版本，请稍后再试。

### Memory line of an answer

- The Memory Entries that a Run wrote, and the entries that its answer used, show as one line below its answer and above 复制 and the time: 12 px `--muted` text after the bookmark symbol of 14 px in `--faint` ([ADR 0130](../adr/0130-give-a-memory-write-result-its-entry-and-show-the-writes-as-one-line.md), [ADR 0131](../adr/0131-mark-the-memory-entries-that-an-answer-used-with-a-list-in-the-finish-call.md)). The line is a part of the answer in the history, after a reload, and in a Conversation that opens later. A Run with no write and no used entry, a Run before ADR 0131 for its used entries, and background Memory work have no line. A Run that ended with a failure sentence shows the sentence and the line. A Run with only Memory writes and used entries has the line and no 复制, and it has its row only as the last turn or as a turn with more than one version; when its writes leave no place, it shows what a Run with no result shows.
- Each entry is one place, <type> · <title>, with the group name of 记忆 as the type: a character entry is 人物 · <name>. Several writes of one Run to one entry are one place with the last title and the effect of the Run: 已记住 when the Run made the entry and it exists after the last write, 已更新 when the entry existed before the Run, and 已删除 when the Run deleted an entry that existed before it. An entry that the Run made and deleted has no place. The place has the type of the last write.
- A used entry is one place, <type> · <title> · 第 N 句, where N is the place of its sentence in the text that the Run read last: a character entry is 人物 · <name> · 档案第 N 句. An entry that the Run did not read, or whose sentence is not in that text, has no sentence part. A sentence ends at 。！？ (marks in a row are one end) with the closing marks after them (”’」』》）, `"`, `'`), or at a line break; the Server gives it.
- One entry: the line is the whole place, 已记住：<type> · <title>, or 已更新, 已删除, or 参考了 in place of 已记住.
- More entries: the line is the count of each effect that the Run had, in the order 已记住 N 条，已更新 N 条，已删除 N 条, then 参考了 N 条记忆 for the used entries, with the fold arrow. An effect with no entry has no part. A press opens the list with no box, and the list comes into view: one line for each entry, the writes in their order and then the used entries in the order of the model, with the title in `--ink-soft`. Each line has its 已记住, 已更新, 已删除, or 参考了 before it when the count has more than one part.
- At hover or keyboard focus of a used entry with a sentence part, a small card at the left of the panel shows the sentence: `--surface`, radius 12, `--shadow-menu`, 12 px `--ink-soft` text, at most 300 px wide and 10 lines high: a longer sentence is cut with an ellipsis. It stays in the window, and the line names it. It closes when the pointer or the focus leaves, at Esc, and at a scroll, and it takes no focus. A deleted used entry with a sentence takes the keyboard focus for its card and has no press.
- The line and each line of the list are 4 px x 8 px inside their box, radius 8, `--fill` and `--ink-soft` at hover. A line of the list starts below the text of the count. A cut line ends with an ellipsis.
- A press on an entry opens the settings card at 记忆, or at 人物 with its character selected, with the entry in view, the focus on it, and the landing mark on it. Open fields of another entry with text not saved ask first ("Memory page"); fields of 记忆 that are open when the read gives the entry stay: an open at another entry of 记忆 then selects and marks nothing, and an open at a character entry selects and marks it in 人物. An entry that does not exist at the read of the Run is a line with no link: the Run, a later Run, background work, or the author deleted it. The card opens the section that has the entry at the read of the settings, also when a later write changed its type. When that read does not have the entry, the card opens at the section with no mark. The landing mark of a used entry is on its sentence when the present text of the entry has it, and else on the entry; the marked part comes into view, and the focus stays on the entry. The choice of another section or a close ends the open at an entry. The focus ring of the entry is inside its box.
- After the Run settles, the step 查看了记忆「…」 of an entry that the answer used is not in the fold of the steps: the memory line has it.

### Composer

- The composer is `--surface` with a `--line-strong` border, radius 14, and `--shadow-low`. The scroll rule above is the edge between it and the conversation, and nothing stands between them.
- The bottom row has, from the right: the send button, then the model button. The send button is 28 x 28 px, radius 8, `--accent`, with a white return arrow. It shows only when the author can send. When it shows, the model button moves to the left in 160 ms.
- While the assistant works, a rounded `--ink` square of 12 px takes the place of the send button. It stops the work, and it also shows for a paused AgentRun. When the input has text and the author can send, the arrow shows in its place. When the work cannot be stopped at that time, the place is empty. No other stop or pause control exists. The square and the arrow are two elements, so a press that starts on one and ends after the change does nothing.
- The place stays open from a send or a stop until the work ends, so the model button moves only at the start and at the end of the work. A stop, and a steering input with no Selection Reference, do not wait for the automatic save. A steering input whose Run ended during the save waits for the save as a new message does, and then goes as the next AgentRun. When it can neither go nor wait, it stays in the input with 上次的消息未发送，已放回输入框。请检查后重新发送。 A stop or a steering input of an earlier page load that has no answer goes one time at the load, because its request is frozen and needs no save. When its Run ended, its message stays in the input with the same sentence, and only a press of the author sends it.
- The model button has the model name in `--ink-soft` and the effort in `--muted`. Its menu is 232 px wide, 6 px above the button, with its right edge 8 px inside the composer. It has the groups 模型 and 思考强度, and a grey note at each effort: 关闭 最快, 低 较快, 中 默认, 高 想得更久.
- The chips of the next message are above the input: 24 px, `--fill`, with a remove button that is `--fill-strong` at hover. At most three and a half rows of chips show, so the half row and the soft edge tell that the others scroll. A new chip comes into view.
- The Skill list is a menu with the width of the composer and the heading 技能. Each row has the spark and the Chinese name of the Skill, which is the text of its description before the first ：. Without such a text, the row has the name of the Skill. The chip of a selected Skill and the label of a sent Skill show the same name.

## Export card

- 导出稿件 opens a card of 420 px. Its first choice is 全部稿件, with the counts of Volumes and Chapters. The foot has 取消 and 导出 in `--accent`.
- One click of 导出 shows 正在导出… on the button, the download starts, and the card closes. The file is `<Project title>.txt`. Each of `/ \ : * ? " < > |` and each control character in the name becomes `_`. A failure and an unknown result stay in the card: 这次没有导出成功。 and 重试. A closed card starts no download. The page never shows the exported text.
- The file has the manuscript that the page shows at the click. 正在导出… shows at the click, and the command waits for the end of each change that the page shows and the Server does not have yet: a change of the tree, a create that waits, 接受, 拒绝, 撤销, Arrival Input, a change of the default first line, and then the save of the editor. When the Server does not apply one of them, the card shows 稿件还没有保存好，这次没有导出。 and 重试, and no file comes. 重试 waits again, with no timer. The Server reads the manuscript when the command arrives, so a change in another tab during the wait can be in the file. The counts of the card are the rows of the tree, also a new row.
- In the file, an indented paragraph starts with two U+3000 characters (全角空格). A flush paragraph and a small heading start with none, and an empty paragraph gets no characters. A paragraph with no first line of its own takes the default of the Project when the Server takes the export command.
- A choice row has `--fill` at hover. Its ring is `--faint` when it is empty, and `--ink` of 5 px when it is chosen.
- The second choice is 选择卷和章. It opens a list of 252 px at most, with `--line`, radius 8, and `--assistant-panel`, below the choice. When the window has room, the closed card is in the middle of the window, and the card top stays where it was before the list opened. The list has a row for each Volume with a Chapter, in the order of the tree, and no row for a Volume with no Chapter. A Volume row has a fold symbol, a check, its title, and its count of Chapters (N 章). It stays whole at the top of the list while its Chapters scroll, with a band edge of 4 px below it ("Scroll"). Its fold symbol has the name of its Volume, and its focus ring is inside it. When the list first shows with the tree, it has the Current Chapter selected and its Volume open, and the first selected row shows. The check of a Volume selects or clears each of its Chapters, and it has a dash when only some of them are selected.
- With 选择卷和章, the foot shows 已选 N 章, or 还没有选择 and a grey 导出 in `--fill` and `--faint` that starts nothing. The file has the selected Chapters in the order of the tree, and each Volume that has one of them. A new row that waits for its create can be selected, it stays selected when the create gets its answer, and the export waits for the create. A change of the choice or of the selection ends the last attempt: its sentence and 重试 go. While 正在导出… shows, the choices and the list take no change. Each close of the card ends each intent, also after a download.
- When a selected Chapter is no longer a live Chapter of the Project at the Server, no file comes, the card stays open with 选中的章节有变化，请重新选择。, and the list reads the tree again.

## Settings card

- The settings are a card of 920 x 680 px, and less in a small window, so that 40 px stay free at each window edge, with one size for all sections. The row at the top has 项目设置 and a cross. At the left is a navigation of 196 px with rows of 34 px: 项目指令, 记忆, 人物, 正文. At the right is the section.
- A section has a heading, one grey sentence, and rows with a hairline between them. The control of a row is at its right. A field has `--fill` and no border.
- The section 正文 has the row 段落首行 with a choice ("Choice") of 空两格 and 顶格. A press shows in the manuscript at the click. A failure puts the earlier choice back and shows a sentence in the section.
- A link to a source closes the card and opens the Chapter or the Conversation with no page load. When the workspace cannot open it now, the card, its text, and the focus stay, and the card shows a sentence. In a Project with no Chapter, a link to a Chapter loads the page of its address. The address `/projects/{id}/settings` opens the workspace with the card open.
- A close while a save waits closes at the click. After a failure, the card opens again at that section with its sentence.

### Memory page

- 记忆 has the layout of 人物: at the left a list of 208 px with the titles below their type names, in the order of the Memory Index; at the right the selected entry. The first entry is selected. The list scrolls alone, with the fade of the standard at an edge that has more.
- The entry has its title (`--font-serif`, 17 px, 600), the origin line, 编辑 and 删除 at the right of the title, and its text. The origin line is one item and the time: the source as a link, 你让助手记住的 as a link to its Conversation, or 你改过的 as text with no link. The link is `--muted` with a `--line-strong` underline. The time has the form of the time of an answer (2 天前), with the full date and time at hover.
- A flag is the tag 可能已过时 after the title (12 px, `--muted` on `--fill`, `--radius-12`) and a note below the text (`--fill`, `--radius-8`): the reason, its source, and 改成对的内容，或删除这条记忆。. 人物 keeps its flag.
- 编辑 changes the entry in place into 标题 (34 px), 内容 (200 px), 取消, and 保存, with the focus at the end of the text. The fields have `--fill` and no border, and a focused field has `--surface` with a `--faint` border, as each field of the card. 保存 is disabled while the title or the text is empty, and it sends both with no white space at their two ends. The entry shows the change at the click, with 你改过的, 刚刚, and no 可能已过时. After 保存 or 取消 the focus is on 编辑. One change waits at a time: while it waits, 编辑 of each entry and 删除 of its entry are disabled.
- A refusal or a failure opens the fields again with the text of the author, one sentence, and the focus in 内容. When the entry changed on the Server, the sentence says so, 保存 waits for the new read, the present entry shows below the fields, and the next 保存 goes against it. When the read has no such entry, or has it as a character, the fields stay with their sentence and 保存 is disabled.
- 删除 asks nothing. The entry leaves the list, the next entry shows (else the entry before it), and the focus is on its row, or on 撤销 when the list is empty. The foot of the list is below the list, with a hairline above it, and the list above it ends with the fade of the standard when it has more. The foot shows 已删除。 or 已删除 N 条。 (12 px, `--muted`) with 撤销 (28 px, 13 px text). Each section has its own foot. Each 撤销 takes back the last delete of its section, with the landing mark on its row and the focus on the row; with the fields of an entry open, the selection and the focus stay with the fields. When the section holds no more deletes, the foot shows 已恢复。 until the next 删除, a change of the section, or the hide of the card. The hide of the card sends the deletes of each section; a change of the section sends nothing, and a reload before the hide deletes nothing (ADR 0133). 人物 has the same 删除.
- Text that is not saved asks with the question card 这条记忆有未保存的修改 (确定离开吗？, 离开, 留下) before the choice of another entry, the choice of another section, a press on another entry in the memory line of an answer, and a close of the card. After that press, 留下 shows 记忆 with the fields and the focus in 内容, with no landing and no mark; a press on the entry of the fields asks nothing, and the fields stay. With text not saved in 项目指令 too, a close asks with 项目指令和这条记忆有未保存的修改.

## Other pages

The home page, the page of a deleted Project, the recovery panels, the Subrun drawer, and the question before a Project Deletion use the base values and the common parts. Their content does not change.
