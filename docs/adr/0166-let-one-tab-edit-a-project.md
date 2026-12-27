# Let One Tab Edit a Project, and Show the Others Read-Only

[ADR 0107](0107-let-each-tab-of-a-project-write-and-remove-the-project-writer-lock.md) let each tab of a Project write. The author refused there a read-only tab with a button. Each tab then had its own Editor Session, and the page got rules for text and decisions of a closed tab, for a Chapter that another tab set current, and for two tabs with one Session. On 2026-12-26, with the clean-up of the page, the author decided for the read-only tab: one tab of a browser edits a Project, as an ordinary editor has one cursor. This ADR replaces [ADR 0122](0122-take-over-the-open-work-of-a-closed-tab-and-retain-it-first.md).

## Rules

1. A page asks for the Web Lock of the Project when its open starts (`apps/web/src/project-edit-lock.ts`), and it keeps the lock until the page ends. The tab with the lock edits. The Server has no such lock, and each Editor Session of the owner can still write.
2. A tab without the lock reads the Project and shows it. It makes no Editor Session, and it does not open the Local Edit Journal. Each control that sends a command is disabled, and also the message field. The author can select and copy text, search, and export. An export is a command, and it changes nothing of the Project.
3. The line 这个项目正在另一个标签页中编辑。 shows above the title, with the button 在这里编辑. The button takes the lock from the other tab.
4. A tab that loses the lock puts its last input into the Journal, closes the Journal, and opens the Project again read-only. It sends no save after that. A request in flight can still land. The tab with the lock asks for the result of a save, and it shows the retry of a decision, as after a reload.
5. A tab without the lock waits for it. When the editing tab closes or stops, the browser gives the lock to a waiting tab, and that tab edits with no act of the author. A reload of the editing tab takes the lock back, because a waiting tab can get it between the two documents.
6. The browser stores the name of one Editor Session for each Project (`localStorage`). Each open of a tab that edits goes on in that Session: a new tab, a reload, a tab that takes the lock, and a tab that waited. There is no other path for the work of an earlier tab.
7. At the first open with no stored name, the text of the partitions of earlier clients goes into 本地恢复内容 one time.
8. When the stored Session never opens again (HTTP 404 `resource_unavailable`, or a failed check), its text goes into 本地恢复内容, and the same open makes a new Session. A failure that can pass changes nothing.
9. When the Project has another Current Chapter than the unsaved text, the page opens the Current Chapter, and the text goes into 本地恢复内容. The page does not set the earlier Chapter current again.
10. A read-only tab reads its Chapter, the tree, and the open suggestions again at each return to the front.
11. In a browser with no Web Locks, each tab edits, and no line shows.

The catch-up of ADR 0107 stays. An Acceptance whose answer is lost, with input after it, gives one tab a later Revision than its base, and that input must not be lost. The commands that already wait in the queue of [ADR 0164](0164-one-queue-for-the-acts-of-the-author.md) end normally in the tab that lost the lock.

## Considered Options

- A list of tabs with messages between them (`BroadcastChannel`). Rejected: it is a second mechanism next to the lock, and the browser already ends a lock with its page.
- Keep one Editor Session for each tab, and copy the text at the change of the tab. Rejected: it needs a second rule for each request in flight.
- Delete the catch-up too. Rejected: see above.

## Limits, with no fix

- Two computers, or two browsers, can still edit one Project. The later save gets a conflict, and the catch-up puts its text on the later Revision.
- Of two windows side by side, the read-only one shows the text of its last return to the front.
- A tree command that waited in the first tab can land after the second tab read the tree. The second tab sees it at its next tree read, or its next tree command conflicts and reads the tree.
- With no Web Locks, two tabs share one Editor Session.
