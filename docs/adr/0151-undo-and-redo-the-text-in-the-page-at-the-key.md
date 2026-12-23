# Undo and Redo the Text in the Page at the Key

On 2026-12-23 the author decided that an undo shows at the press and that a redo exists, as in an ordinary editor (#2577). ⌘Z waited for the Server, and one press could take back the text of a full save. The page now keeps the undo and redo steps of each Chapter in memory (`apps/web/src/chapter-edit-history.ts`). ⌘Z applies the latest step in the same frame, and ⇧⌘Z or ⌘Y applies it again. The result goes to the Server as an ordinary Author Edit that names what it takes back ([ADR 0150](0150-let-a-save-name-the-author-actions-that-it-takes-back.md)). With no step before the present, ⌘Z is Author Undo, as before.

## Rules

1. A run of typing is one step: letters, deletions, compositions, and the replacement of a selection. No time ends it. A caret move, a paste, a cut, a drop, Enter, and each paragraph command end it, and each of the last five is a step of its own.
2. A step has the changed Blocks from before and after it, with identity, kind, text, and first line, and the two selections. It applies only when its Blocks are the same as the step left them. Else another change is in that text: the steps of the Chapter go, and nothing changes. A step that the editor refuses (an open candidate, a limit, an open save of a candidate) stays.
3. An action that only the Server can take back is an entry between the steps: a command of the tree, an applied Acceptance, or a Withdrawal. ⌘Z at such an entry is Author Undo, so the latest act of the author always goes first. A Rejection is no such entry, because Author Undo cannot take it back.
4. Author Undo never takes back an action that the page made with an undo or a redo. Else it puts text back that the author took away, when the Server could not make the save a Compensation.
5. A held key repeats the steps of the page and stops at the first action of rule 3, or at the start. Each Author Undo needs its own press, because it can change a place that the author does not see.
6. The steps stay through a Chapter switch and a new start of the editor. A reload ends them. New input ends the redo.

## Considered Options

- The history of ProseMirror. Rejected: it keeps positions in one document, so it ends with each hydrate of the editor and with each switch, and it takes text of the Agent back as text of the author.
- Undo of the page only, with no name in the save. Rejected: see ADR 0150.
- A durable redo at the Server. Rejected: the redo of an ordinary editor also ends with the page, and an Author Action that opens again needs a new kind of Author Action.

## Consequences

- This replaces rule 3 of [ADR 0123](0123-show-an-action-of-the-author-at-the-click.md) for the undo of text, and the ⌘Z consequence of [ADR 0125](0125-refuse-each-input-in-a-paragraph-with-an-open-candidate.md): an undo step is an input of the editor, so rule A of ADR 0125 refuses it in a paragraph with an open candidate.
- The Server has no clear of a first line ([ADR 0126](0126-store-the-first-line-of-a-paragraph-on-its-block-and-a-default-on-the-project.md)). The undo of a first line sets the value that the paragraph showed, so that paragraph does not follow a later change of the default of the Project. Author Undo takes the own value away.
- An Acceptance or a Withdrawal with no known result that the page later finds applied is no entry. ⌘Z then goes to the step before it.
