# One Queue for the Acts of the Author

Each act that shows at the click ([ADR 0123](0123-show-an-action-of-the-author-at-the-click.md)) was a guess of the page about the Server. So each pair of acts needed its own wait rule, and some acts were lost with no sentence. On 2026-12-26 the author decided that the page has one queue for the commands of the tree, the decisions on a Proposal, and the Author Undo. It shows what the Server said last, with the waiting acts on it. One goes at a time, so the order of the presses is the order of the requests.

An act that fails ends the acts that need its result, and the others go on. An act with no answer goes again with the same key, because the key gives one effect.

The page makes the ids of a new Chapter or Volume at the press, so the author can use the new row before the answer.

## Considered options

- One more rule for each pair of acts. Rejected: the page had 115 wait rules.
- A library for the state of the Server. Rejected: it orders no acts on different objects.

## Consequences

- An act with no answer stops the later acts for more than two minutes in the worst case. When the Server does not answer at all, the decisions behind it end too, because each one can wait as long.
- The text of the manuscript is not in this queue ([ADR 0167](0167-store-the-unsaved-text-as-the-whole-text.md)).
