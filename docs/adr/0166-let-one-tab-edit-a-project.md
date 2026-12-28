# Let One Tab Edit a Project, and Show the Others Read-Only

Each tab of a Project could write ([ADR 0107](0107-let-each-editor-session-of-a-project-write-and-remove-the-project-writer-lock.md)), so the page needed rules for the work of a closed tab and for a Chapter that another tab set current. On 2026-12-26 the author decided that one tab of a browser edits a Project, as an ordinary editor has one cursor. On 2026-12-27 the author approved the form: a line with the button 在这里编辑, read-only until the click, and the text read again at each return to the front.

The tab that holds the Web Lock of the Project edits. The browser ends the lock with its page, so no tab stays locked out. All tabs of the browser use one Editor Session, so an earlier tab needs no second path. A tab that the author does not see never takes the edit.

## Considered options

- Messages between the tabs (`BroadcastChannel`). Rejected: it is a second mechanism next to the lock.
- Delete the catch-up of ADR 0107 too. Rejected: one browser also needs it, because an Acceptance with a lost answer and then input leaves the tab on an earlier Revision.
- One Editor Session for each tab, and a copy of the text at the change. Rejected: it needs a second rule for each request in flight.

## Consequences

- The Server has no such lock, so two browsers can edit one Project.
- In a browser with no Web Locks, no tab is read-only.
