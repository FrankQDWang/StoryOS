# Refuse Each Input in a Paragraph With an Open Candidate

The Server refuses each Author Edit that names a Block with an open Block Proposal and does not expect its head (`proposal_head_present`; on 2026-09-27 this rule went from the Chapter to the Block). The editor sent such an edit for a letter, Enter, a paste, a cut, a drop, or an IME composition in that paragraph, so the tab went to 需要处理 and the text was lost (#2351). The author chose rule A on 2026-12-18: a paragraph with an open candidate takes no input. One function of the editor (`refusedBlocks` in `candidate-input-rule.ts`) decides each refusal from the open candidates that the page knows, also while it draws no card during a save, from the selection as the author made it, and from the edit. These paths call it before they change the text, the selection, or the clipboard: Enter, each deletion key of the keymap of TipTap on the platform as the matcher of ProseMirror reads it, the `insertText` and `delete*` input events, a paste, a cut, a drop, the start of a composition, ⌘⌥1, ⌘↑, ⌘↓, the rows of the paragraph menu, and the selection card. Each other change of a Block, for example a spell-check replacement that the editor reads from the page, gets only the check of the transaction filter. The filter makes no check while a crossing or a refused composition is open, and the end of that composition settles its text. The author accepts or rejects the candidate, or changes the candidate text. A refused input sends no request, and the card shows 请先接受或拒绝。 A refused composition is open input until its end.

## Considered Options

- **Rule B: the Server stores the edit, and the candidate stays on its earlier base.** This is the literal sentence of #1211, but an Accept then replaces the new text of the author. It needs a Server change against two tests and ADR 0116, and Enter, a join, a removal candidate, and Author Undo get new edge cases.
- **Rule C: the Server stores the edit and withdraws the candidate.** One key by accident loses a candidate that a Run made, and the Author Edit contract must close an Operation and open it again at Undo (ADR 0076).

## Consequences

- An input whose selection touches such a paragraph, its edges included, is refused as a whole, also after ⌘A.
- The same rule closes a paragraph that shows another text than the document, for example the text of a 接受 before its answer (#2712). It has no card, so no sentence shows.
- A move names only the Block that the Server sees move, so ⌘↓ in a paragraph with a candidate moves the next paragraph up and is stored.
- The full replacement of ADR 0064 replaces target text that the Server stored before the candidate opened. The editor refuses an edit of the target while the candidate is open.
- An undo or a redo of the text of such a paragraph is an input, and this rule refuses it ([ADR 0151](0151-undo-and-redo-the-text-in-the-page-at-the-key.md)). An Author Undo is not (ADR 0076).
- A tab that sends such an edit before it reads the candidate still gets the conflict. #2359 gives that tab its way back.
