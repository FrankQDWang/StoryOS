# Separate Author Edit Challenge Admission From Shared Command Admission

One Command Challenge budget of 10 for each minute served each project command, so normal writing stopped after a few sentences and the 11th Author Undo in one minute made the editor read-only. The Server derives the Challenge Rate Class from the project command kind: `applyAuthorEdit` and `undoLatestAuthorAction` share the `author_edit` class with its own counter and a capacity of 120 for each 60-second window, and the other project commands stay in the `shared` class, so writing and the other author commands cannot use the budget of each other and each class keeps a bound on resource use. The capacity covers fast pinyin input of approximately 75 to 100 composition confirmations in one minute, with a margin for structural edits and Undo, which cannot occur more frequently than the earlier Forward Author Actions.

## Considered options

- A larger shared budget. Rejected, because sustained writing would still use the budget of the other author commands.
- No limit for Author Edit. Rejected, because it removes the bound on resource use.
- A separate `author_undo` class. Rejected, because it needs a migration and a capacity with no measured Undo rate.
- Hold new input until a waiting Undo settles. Rejected, because the held input would wait outside the Local Edit Journal. The editor has at most one Author Undo in progress, and new input abandons it.

## Consequences

- Class membership is not part of a rate policy revision, so a move of a command kind to another class adds no revision and no migration.
