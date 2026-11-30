---
status: accepted
---

# Fix the Small Defects of the First Use of the Personal Instance

The author decided this on 2026-11-29 in conversation, after a review of the issue list of the first use of the personal instance (2026-11-24 and 2026-11-27, issues #1871, #1872, #1873, and #1869). The author selected "fix the small defects first", before the streamed output of the assistant. The author selected three items that change the look or add an entry: the paragraph look, the `/` entry of the Skill picker, and the first Chapter of a new Project (option A of three drawn options). The coordinator decided each other item by the usual behaviour of writing and chat products.

## Context

- The author writes a novel on the personal instance each day. Many small defects make a correct product look broken: Enter does not send, Markdown shows as characters, `新对话` keeps the earlier Conversation on the screen, the word count is stale after an undo, a new Project opens a workspace with no next step, paragraphs have no gap and no indent, and more.
- [ADR 0089](0089-deliver-standard-skills-from-the-deployment-and-load-them-with-host-tools.md) section 5 names the `$` picker, and section 8 says that the panel gives the reason of the Agent for a loaded Skill.
- The word count comes from the Server statistics (`storyos.statistics.unicode-16.0.0.v1`). The Web client reads it again only at some events, so it is stale after an undo and during typing.

## Decision

### 1. The assistant panel

- **Send keys.** Enter sends the message. Shift+Enter adds a line. Cmd+Enter (Ctrl+Enter) also sends. Enter during an input-method composition does not send. When the Skill picker is open, Enter selects a Skill, as today.
- **Markdown.** The panel shows the answer of the assistant with a small set of Markdown: bold, italic, block quote, lists, headings as bold lines, and line breaks. The panel does not show HTML from an answer and makes no element from it. Other Markdown shows as text.
- **New Conversation.** After a click on `新对话`, the panel shows an empty new Conversation. The earlier Conversation stays in `历史对话`.
- **Scroll.** After a send and when a new result arrives, the panel shows the newest message. The list of `历史对话` opens where the author sees it.
- **Skill entry.** `/` at the start of the input or after a space also opens the Skill picker. `$` and `￥` stay. The picker also finds a Skill by words of its description. This changes section 5 of ADR 0089.
- **Skill use line.** The panel names each Skill that a turn used, in one short line, with no reason of the Agent. This changes section 8 of ADR 0089.
- **Status words.** The panel uses plain words for the status of a Run. It shows no word that names an internal step (`请求结果待确认`, `结果尚未生成`). A Run that showed a result keeps that result on the screen until the Run settles.
- **Send during an automatic save.** The send button stays available while the automatic save runs. A send waits for that save, then sends the message, so that the Run gets the saved text.

### 2. The editor

- **Paragraph look.** Each paragraph has a first-line indent of two characters and a small gap after it.
- **Empty Chapter.** A click in the empty area of the editor puts the caret in the Chapter.
- **Drop on an empty area.** A drop on the editor outside text, in a gap between blocks or below the last block, goes to the end of the nearest block above the drop point. Below the last block, it goes to the end of the last block that takes a caret. The drop then inserts its text at that point and replaces no selected text. This is an exception to the rule of [ADR 0072](0072-replace-only-the-first-owner-part-of-a-crossing-author-edit.md) "Drop" for a drop point that is not in text: these areas are new in this decision and are not text, so a drop there must not replace a selection in another part of the Chapter. The coordinator decided this on 2026-11-29.
- **Selection bubble.** The bubble `添加到对话` shows above the first selected line and does not cover the text of the next line. When the top of the panel has no room for it, it shows directly below the last selected line. There it can cover the top part of the next line.
- **Word count.** The Web client counts the characters of the shown Chapter with the profile `storyos.statistics.unicode-16.0.0.v1` and shows the count at once after each change, also after an undo. The Server statistics stay the stored count for the other statistics.

### 3. The workspace and the pages

- **New Project.** When the author creates a Project, the Web client also creates the first Volume (`第一卷`) and the first Chapter (`第一章`), and opens that Chapter with the caret in it. The author can rename both later. When a step of this sequence fails, the Project opens as it is, and the tree shows how to create a Chapter.
- **New Chapter.** After the creation of a Chapter, the workspace opens it. The last Chapter of a Volume also has `在下方创建章`.
- **Address and title.** When a Project opens, the address is the address of that Project (ADR 0094 section 9), so a reload keeps it. The browser tab title is `<Chapter title> · <Project title>`.
- **Way back.** The workspace has a link to the list of Projects.
- **Home page.** The home page has a style and does not say `本地写作已就绪`. It shows no new data.

## Not in this decision

Redo (the rules of ADR 0003 and ADR 0067 stay: no generic durable redo), a layout for a narrow window, a snippet in a search result, a date or a size on the home page, a Chinese display name of a Skill, the removal of a Project, the streamed output of the assistant, and new editor functions.

## Consequences

- Tests that pin the earlier behaviour change: Enter adds a line, the sentence `本地写作已就绪。`, the `新对话` divider of the author voice journey, and the workspace `空工作区`.
- No contract of the Server and no wire form changes. The word count profile is the same in the Server and in the Web client.
