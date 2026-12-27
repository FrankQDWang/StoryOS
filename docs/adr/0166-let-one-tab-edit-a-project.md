# Let One Tab Edit a Project, and Show the Others Read-Only

[ADR 0107](0107-let-each-tab-of-a-project-write-and-remove-the-project-writer-lock.md) let each tab of a Project write. The author refused there a read-only tab with a button. Each tab then had its own Editor Session, and the page got rules for text and decisions of a closed tab, for a Chapter that another tab set current, and for two tabs with one Session. On 2026-12-26, with the clean-up of the page, the author decided for the read-only tab: one tab of a browser edits a Project, as an ordinary editor has one cursor. On 2026-12-27 the author approved its form: the line with the button, read-only until the click, and the text read again at each return to the front, not live. This replaces the refusal at ADR 0107. The rule holds only in one browser. This ADR also takes the place of the decision of 2026-12-14, by which a new tab took over the open work of a closed tab.

## Rules

1. A page asks for the Web Lock of the Project when its open starts (`apps/web/src/project-edit-lock.ts`), and it keeps the lock until the page ends. An open that gives no Project gives the lock back. The tab with the lock edits. The Server has no such lock, and each Editor Session of the owner can still write.
2. A tab without the lock reads the Project and shows it. It makes no Editor Session, and it does not open the Local Edit Journal. Each control that sends a command is disabled, and also the message field. The author can select and copy text, search, and export. An export is a command, and it changes nothing of the Project.
3. The line 这个项目正在另一个标签页中编辑。 shows above the title, with the button 在这里编辑. The button takes the lock from the other tab. The line stays until the page takes input.
4. A tab that loses the lock takes no act of the author from that moment: each entry of an act asks the one state of the lock (`editsProject`). It ends a Chapter switch in progress and each ⌘Z that waits. It puts its last input into the Journal, closes the Journal, and opens the Project again read-only. It sends no save after that. A request in flight can still land. The tab with the lock asks for the result of a save, and it shows the state of the Server for a decision, as after a reload. Each of the two tabs stays on the Chapter that it showed.
5. A tab gets the edit only when the author is at it. A read-only tab waits for the lock from its return to the front, or the focus of its window, until the author leaves it. So after the editing tab closed or stopped, the first tab that the author goes to edits with no other act. A tab that the author does not see never takes the edit, and never sets its own Chapter current. A request that does not wait is not sufficient: the lock of a closed tab can end after the next tab came to the front. A reload of the page of the Project takes the lock back when that tab edited, because the browser can answer the new document before the lock of the earlier one ended. A mark in `sessionStorage` tells it, and the load of another page ends the mark.
6. The browser stores the name of one Editor Session for each Project (`localStorage`). Each open of a tab that edits goes on in that Session: a new tab, a reload, a tab that takes the lock, and a tab that waited. There is no other path for the work of an earlier tab.
7. At the first open after the upgrade, the unsaved text of an earlier client goes into 本地恢复内容 one time ([ADR 0167](0167-store-the-unsaved-text-as-the-whole-text.md)).
8. When the stored Session never opens again (HTTP 404 `resource_unavailable`, or a failed check), the same open makes a new Session, and the unsaved text goes on in it ([ADR 0167](0167-store-the-unsaved-text-as-the-whole-text.md)). A failure that can pass changes nothing.
9. When the Project has another Current Chapter than the unsaved text, the page opens the Current Chapter, and the text goes into 本地恢复内容. The page does not set the earlier Chapter current again. In a Project with no Chapter, the text goes there too, because no editor can show it.
10. A read-only tab reads its Chapter, the tree, and the open suggestions again at each return to the front, also with no Chapter. It can show each Chapter, also the one of its address.
11. In a browser with no Web Locks, no line shows and no tab is read-only.

The catch-up of ADR 0107 stays. An Acceptance whose answer is lost, with input after it, gives one tab a later Revision than its base, and that input must not be lost. The commands that already wait in the queue of [ADR 0164](0164-one-queue-for-the-acts-of-the-author.md) end normally in the tab that lost the lock.

## Considered Options

- A list of tabs with messages between them (`BroadcastChannel`). Rejected: it is a second mechanism next to the lock, and the browser already ends a lock with its page.
- Keep one Editor Session for each tab, and copy the text at the change of the tab. Rejected: it needs a second rule for each request in flight.
- Delete the catch-up too. Rejected: see above.

## Limits, with no fix

- Two computers, or two browsers, can still edit one Project. The later save gets a conflict, and the catch-up puts its text on the later Revision.
- Of two windows side by side, the read-only one shows the text of its last return to the front.
- A tree command that waited in the first tab can land after the second tab read the tree. The second tab sees it at its next tree read, or its next tree command conflicts and reads the tree.
- With no Web Locks, two tabs share one Editor Session. The second tab that types gets 需要处理, and its input goes into 本地恢复内容.
- No order is between the last write of the first tab and the read of the Journal by the second tab. A click on the button within milliseconds of a key can miss that key: the second tab then shows 需要处理 at its next input, and that input goes into 本地恢复内容.
- Input that waits in memory for an earlier save goes into 本地恢复内容, and not into the editor of the second tab.
- Letters typed on an arriving Chapter during a switch stay in the notice of the first tab.
- When the browser takes no write of the last input, the first tab stays as it is, with 需要处理.
- A held delete of a Memory Entry in the first tab goes to the Server when its settings card closes.
- A tab that gets the lock with no network shows 无法打开项目 until a reload.
- The first tab shows 无法打开项目 when its read-only open fails.
- When the browser takes no write of the last input, and the edit then comes back to the first tab, the editor stays stopped with 需要处理, and no line shows, until a reload.
- A take-over near the end of an open can put the same text into 本地恢复内容 two times.
- A tab of the page before this decision does not hold the lock. The text that it leaves after the first open of this page is in no list, so the author closes the other tabs before the install.
