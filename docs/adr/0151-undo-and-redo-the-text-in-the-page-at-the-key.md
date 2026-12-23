# Undo and Redo the Text in the Page at the Key

On 2026-12-23 the author decided that an undo shows at the press and that a redo exists, as in an ordinary editor (#2577). ⌘Z waited for the Server, and one press could take back the text of a full save. The page now keeps the undo and redo steps of each Chapter in memory (`apps/web/src/chapter-edit-history.ts`). ⌘Z applies the latest step in the same frame, and ⇧⌘Z or ⌘Y applies it again. The result goes to the Server as an ordinary Author Edit that names what it takes back ([ADR 0150](0150-let-a-save-name-the-author-actions-that-it-takes-back.md)). With no step before the present, ⌘Z is Author Undo, as before.

## Rules

1. A run of typing is one step: letters, deletions, compositions, and the replacement of a selection. No time ends it. A caret move, a paste, a cut, a drop, Enter, and each paragraph command end it, and each of the last five is a step of its own. A letter and its deletion leave no step, and they end the run too.
2. A step has the changed Blocks from before and after it, with identity, kind, text, and first line, and the two selections. It applies only when its Blocks are the same as the step left them. Else another tab, the Server, or a decision of its candidate changed that text: the step leaves the list with no change, and the same press goes on to the step before it. A step that the editor refuses (an open candidate, a limit, an open save of a candidate) stays.
3. The save of an undo names the first open save after the latest earlier state with its text. A letter and its deletion are open saves with no step, so before an Author Undo one save with no change takes them back by the same rule. It names a Block with no open candidate.
4. Author Undo never takes back an action that the page made with an undo or a redo. Else it puts text back that the author took away, when the Server could not make the save a Compensation. When such an action stays the latest one, the page shows that no earlier action can go back.
5. A held key goes back to the earliest step of the page and starts no Author Undo. Each Author Undo needs its own press, because it can change a place that the author does not see.
6. The steps stay through a Chapter switch and a new start of the editor. A reload ends them. New input ends the redo.

## Considered Options

- The history of ProseMirror. Rejected: it keeps positions in one document, so it ends with each hydrate of the editor and with each switch, and it takes text of the Agent back as text of the author.
- Undo of the page only, with no name in the save. Rejected: see ADR 0150.
- A durable redo at the Server. Rejected: the redo of an ordinary editor also ends with the page, and an Author Action that opens again needs a new kind of Author Action.

## Consequences

- This replaces rule 3 of [ADR 0123](0123-show-an-action-of-the-author-at-the-click.md) for the undo of text, and the ⌘Z consequence of [ADR 0125](0125-refuse-each-input-in-a-paragraph-with-an-open-candidate.md): an undo step is an input of the editor, so rule A of ADR 0125 refuses it in a paragraph with an open candidate.
- The Server has no clear of a first line ([ADR 0126](0126-store-the-first-line-of-a-paragraph-on-its-block-and-a-default-on-the-project.md)). The undo of a first line sets the value that the paragraph showed, so that paragraph does not follow a later change of the default of the Project. Author Undo takes the own value away.
- ⌘Z takes a step of the text before a command of the tree, an Acceptance, or a Withdrawal, also when that command is later. The order of the two kinds is the next part of #2577.
- The undo of text in a candidate, and of a first line, is no Compensation at the Server. Author Undo then reaches no earlier action, and after a reload it can put the text back (issue 2586).
