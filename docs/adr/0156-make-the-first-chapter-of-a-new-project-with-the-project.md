# Make the First Chapter of a New Project With the Project

The page made the first Volume and the first Chapter of a new Project with two commands, so they were actions of the author, and one ⌘Z in an untouched Project took 第一章 away (#2603). In an ordinary editor, ⌘Z in a new document does nothing. Now Create Project makes the two in its own transaction, and they are no act of the author.

## Considered options

- Keep the two commands, and mark their actions as no act of the author. Rejected: each reader of the Author Undo Frontier then needs the mark.
- Refuse such an Undo in the page. Rejected: the page cannot know from the Frontier that the author did nothing.

## Consequences

- A Project from before this change keeps its two open actions.
