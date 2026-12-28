# Refuse Each Input in a Paragraph With an Open Candidate

The Server refuses an Author Edit in a Block that has an open candidate, when the edit does not name the head of its Proposal. The editor sent such edits, so a letter in that paragraph stopped the tab, and the text was lost (#2351). On 2026-12-18 the author chose rule A: a paragraph with an open candidate takes no input, and its card asks for a decision first. The author can still change the text of the candidate.

## Considered options

- Rule B: the Server stores the edit, and the candidate stays on its earlier base. Rejected: an Accept then replaces the new text of the author.
- Rule C: the Server stores the edit and withdraws the candidate. Rejected: one key by accident loses a candidate that a Run made.

## Consequences

- An undo or a redo of the text is an input, so this rule refuses it in such a paragraph. An Author Undo is no input.
- A tab that did not read the candidate yet can still send such an edit. [ADR 0158](0158-put-text-that-a-tab-cannot-save-into-the-recovery-list-and-go-on.md) gives its text a place.
