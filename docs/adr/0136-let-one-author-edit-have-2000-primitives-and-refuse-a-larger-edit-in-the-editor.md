# Let One Author Edit Have 2,000 Primitives, and Refuse a Larger Edit in the Editor

A paste is one Author Edit with one step for each new paragraph. The limit of 240 steps stopped the editor at a paste of about 240 lines (#2385). One Author Undo step is one Author Edit, so a larger change cannot go as more than one edit and stay one Undo step. So one Author Edit has at most 2,000 steps (primitives). The editor refuses a change above the limits of one request or of one Chapter before it changes the text, and it stays in use.

The bounds in the editor are never smaller than the real sizes, so the page does not copy the exact measure of the Core.

## Considered options

- More than one Author Edit for one paste. Rejected: the client can stop after a part, and other actions can come between the parts.
- An Author Undo of a group of Author Edits. Rejected: it changes the Undo order for one case.
