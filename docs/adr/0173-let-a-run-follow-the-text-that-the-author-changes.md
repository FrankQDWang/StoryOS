# Let a Run Follow the Text That the Author Changes

A Run compared Chapter Revisions, and the last one that it got was the base of a suggestion. So an edit of one paragraph refused a suggestion for another one, and ended a Run whose message named a paragraph.

The Host now compares texts. A suggestion opens when its paragraph has the text that the model read last, and the Chapter Head is its base. The first changed paragraph of a Run refuses its whole `propose_edit` call while the Run can call again, so the model reads that paragraph again and gives all changes in one Proposal (the Author, 2027-01-02). Named paragraphs follow the Head at each step. While a Chapter does not have the text that a result showed, each request has one sentence with its number, and the model reads it again. A request that continues the response of an earlier Run still carries the text that the model read there, so each comparison has that text too. Only the reads of the Run itself decide which paragraphs it can change.

## Considered options

- Send each changed text again. Rejected: it costs tokens also when the model does not need it.
- Keep a record of what the Host told the model. Rejected: each step can compute it from the shown Revisions.
