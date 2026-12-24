# Undo a Command of the Tree in a Project With No Chapter

The author deleted the only Chapter of a Project, and ⌘Z could not bring it back, also after a reload (#2589). The Undo command needed an Editor Session, and an Editor Session needs a Chapter. The page also learned the Author Undo Frontier only from an Editor Session. Now the same command can come with no Editor Session, and the read of the manuscript tree gives the Author Undo Frontier of a Project with no Current Chapter.

## Rules

1. A request has the two fields `editor_session_id` and `expected_authoritative_revision_id`, or none of them. One field alone is a malformed request.
2. Only a Project with no Current Chapter takes a request with none of them. Each other Project refuses it with the reason `editor_session_required`, before it compares the frontier. A Project with a Chapter always has an editor that can send the two fields, so their protection stays for it.
3. With none of them, the Undo takes back only a command of the tree. For an edit of the text, an Acceptance, an edit of a candidate, and a withdrawal of the author it gives the conflict `wrong_target_head`. The Core has its own kind for the last two, because they had the kind of a command of the tree.
4. The Admission is then an `explicit_project_command`, as for each command of the tree, and the Receipt has no heads. No column of a Receipt tells that its request had no Editor Session, so the database takes such a Receipt for each Undo that has a commit or that changed nothing. The Core is the only guard against an Undo with an Editor Session and a Receipt with no heads.
5. `author_undo_frontier_sequence` is in the answer of the tree read only when the Project has no Current Chapter and has an open Author Action.

## The Page

- The ⋯ of the manuscript and ⌘Z work in a Project with no Chapter. The page sends the frontier of its last tree read, and after each answer it reads the Project again.
- During an Undo each press of ⌘Z counts, as in ADR 0152. When a Chapter opens, or when a sentence shows, the presses that wait go away. A press during a command of the tree does nothing, as in the workspace. Issue #2562 owns a better behaviour for the two.
- The Chapter that an Undo opens gets the caret at the start of its text, in this view and in the workspace, by the focus rule of the UI standards (#2609). The unsent message of the assistant and its Skills go over to the next view.
- During an Undo the page takes no command of the tree, held or sent, and opens no create form, because the Undo can end this view. A form that was open before keeps its text while the view stays. The form goes away, with its text, when the Undo opens a Chapter or takes the Volume of the form back.
- After an Undo with no answer, the page reads the Project, and no waiting press goes on. With the same frontier, the sentence of an Undo that changed nothing shows, and the next press sends the same command with the same idempotency key. With another frontier there is no sentence. The Server did the Undo, or another tab did a command. The page cannot tell the two apart, and it shows the tree of the read.
- The page keeps the command of an Undo with no answer until an answer comes. When the read showed the Undo, no press sends that command again, and it stays in memory until a reload.
- For `wrong_target_head` the page shows the sentence of an action with no way back, because each later press has the same answer.
- The page keeps no record of a frontier with no way back: each press asks the Server again. ADR 0151 keeps such a record in the editor. Here the default is sufficient, because the view has no text step below that action.

## What the Two Fields Protect

| Field | It protects | Why a command of the tree does not need it |
|---|---|---|
| `expected_authoritative_revision_id` | The text of a Chapter against a page that did not see its Head. The Undo of an edit and of an Acceptance compares it. | The Undo of a command of the tree never compared it. Its gate is the exact Author Undo Frontier, which each command of the tree moves. |
| `editor_session_id` | The base of the editor: the Undo of an edit moves the base of this Editor Session to the new Revision. It also names the Chapter that the Admission records. | A Project with no Chapter has no editor with a base to move, and no Chapter to record. |

The binding of the Client Session, the Command Challenge, and the idempotency key stay the same for the two forms.

No order of a record changes, and an Author Undo has no record in the Local Edit Journal. One state stays open. Another tab can have a save on its way when the author deletes the only Chapter. When the Server applies that save after the delete, it is the latest action, each Undo gives `wrong_target_head`, and the delete cannot be reached. Issue #2606 closed this state: the Server refuses such a save.

## Considered Options

- Keep the ID of the last Editor Session in the page. Rejected: a reload in another browser does not have it, and a Project that never had a Chapter has none.
- A new command that takes only a command of the tree back. Rejected: it is a second Undo for the same act, with its own Compensation records and its own Undo Disposition.
- Take the short form for each Project when a command of the tree is at the frontier. Rejected: a page with an editor could then leave the two fields out.
- Give the frontier in each tree read. Rejected: a page with an editor has it from its Editor Session, so there would be two sources.

## Consequences

- Migration 0020 adds one alternative to three stored rules. It changes no stored row and no earlier alternative.
- A deletion of an earlier package can have no prior Current Chapter in its record. Its Undo in a Project with no Current Chapter now opens the restored Chapter. Before, the Project stayed with no Chapter to open.
- The first Volume and the first Chapter of a new Project came from the normal commands, so an Undo could take them back too. Since [ADR 0156](0156-make-the-first-chapter-of-a-new-project-with-the-project.md) they come with the Project.
