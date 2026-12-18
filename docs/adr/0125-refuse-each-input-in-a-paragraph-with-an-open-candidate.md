# Refuse Each Input in a Paragraph With an Open Candidate

The Server refuses each Author Edit that names a Block with an open Proposal and does not expect its head (`proposal_head_present`, since 2026-09-27). The editor sent such an edit for a letter, Enter, a paste, a cut, a drop, or an IME composition in that paragraph, so the tab went to 需要处理 and the text was lost (#2351). The author chose rule A on 2026-12-18: a paragraph with an open candidate takes no input. One rule of the editor (`candidateBlocksOf` in `manuscript-tiptap-adapter.ts`) refuses each edit that names such a Block. The paragraph menu and its keys use the same rule. The author accepts or rejects the candidate, or changes the candidate text. A refused input sends no request, and the card shows 这段有待处理的建议。请先接受或拒绝，或直接修改候选文字。

## Considered Options

- **Rule B: the Server stores the edit, and the candidate stays on its earlier base.** This is the literal sentence of #1211, but an Accept then replaces the new text of the author. It needs a Server change against two tests and ADR 0116, and Enter, a join, a removal candidate, and Author Undo get new edge cases.
- **Rule C: the Server stores the edit and withdraws the candidate.** One key by accident loses a candidate that a Run made, and the Author Edit contract must close an Operation and open it again at Undo (ADR 0076).

## Consequences

- An input whose selection has a part in such a paragraph and a part in another paragraph is refused as a whole.
- The sentence of #1211 about a later edit of the target applies to an edit that the Server stored before the candidate opened on a later head (ADR 0117), not to an edit of the target while the candidate is open.
- A tab that sends such an edit before it shows the card still gets the conflict. #2359 gives that tab its way back.
