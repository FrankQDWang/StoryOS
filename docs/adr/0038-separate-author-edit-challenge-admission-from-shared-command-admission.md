# Separate Author Edit Challenge Admission From Shared Command Admission

[ADR 0165](0165-admit-each-command-with-no-command-challenge.md) replaces this record: no command has a Command Challenge or a rate limit.

One Command Challenge budget of 10 for each minute served each project command, so normal writing stopped after a few sentences and the 11th Author Undo in one minute made the editor read-only. The Server derives the Challenge Rate Class from the project command kind: `applyAuthorEdit` and `undoLatestAuthorAction` share the `author_edit` class with its own counter and a capacity of 120 for each 60-second window, and the other project commands stay in the `shared` class, so writing and the other author commands cannot use the budget of each other. A save uses no Challenge and has no limit ([ADR 0163](0163-save-text-in-one-transaction-with-no-command-challenge.md)), so only an Author Undo, and a page of an earlier release that asks for a Challenge of a save, use the budget of the `author_edit` class. The capacity covers fast pinyin input of approximately 75 to 100 composition confirmations in one minute, with a margin for structural edits and Undo, which cannot occur more frequently than the earlier Forward Author Actions.

## Considered options

- A larger shared budget. Rejected, because sustained writing would still use the budget of the other author commands.
- A separate `author_undo` class. Rejected, because it needs a migration and a capacity with no measured Undo rate.
- Hold new input until a waiting Undo settles. Rejected, because the held input would wait outside the Local Edit Journal.

## Consequences

- Class membership is not part of a rate policy revision, so a move of a command kind to another class adds no revision and no migration.
