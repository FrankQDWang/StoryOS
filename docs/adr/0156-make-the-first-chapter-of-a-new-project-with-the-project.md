# Make the First Chapter of a New Project With the Project

A new Project opened with the first Volume 第一卷 and the first Chapter 第一章. The page made them with the normal commands Create Volume and Create Chapter, so they were two actions of the author. One ⌘Z in a Project that the author did not touch took 第一章 away (#2603). In an ordinary editor, ⌘Z in a new document does nothing. Now Create Project makes the two.

## Rules

1. Create Project takes the optional field `first_chapter` with the titles of the first Volume and of its one Chapter. The Server writes the two in the transaction of the Project and opens the Chapter. Thus there is one Project with one Volume and one Chapter, or nothing.
2. The two are part of the new Project and no act of the author. They get no Author Action, no commit, no Revision envelope, and no Receipt or Activity of their own. The tree revision stays the one of a new Project.
3. The Activity `project_created` names the id of the Chapter, because the answer of the command has only the Chapter. An exact retry gives the answer of the first request from it, also after the author deletes the Chapter. The command digest contains the titles, so the same idempotency key with other titles is another command.
4. A request with no `first_chapter` makes an empty Project, as before. A page of an earlier package sends it, and then its two commands.
5. A Project from before this change stays as it is. Its two actions stay open for an Undo.

## Considered Options

- Keep the two commands and mark their Author Actions as no act of the author. Rejected: each reader of the Author Undo Frontier then needs the mark, and a new Project needs three commands.
- Refuse in the page an Undo that would take the first Chapter away. Rejected: the page cannot know from the frontier that the author did nothing, and another tab or a reload has no such record.
- Give the event no id, and find the first Chapter in the tree for an exact retry. Rejected: a retry after a delete or a new Chapter could then give another answer.

## Consequences

- Migration 0021 adds one alternative to the stored rule of the payload. It changes no stored row, and the payload of an empty Project stays valid.
- The page sends one command for a new Project in place of three, and one read of the tree less. When an answer of the Challenge or of the command does not come, it sends the same request one more time with the same idempotency key. A new Project can no longer open with a Volume and no Chapter because a second command failed.
