# One Queue for the Acts of the Author

Each act that shows at the click ([ADR 0123](0123-show-an-action-of-the-author-at-the-click.md)) was a guess of the page, so each pair of acts needed a wait rule, and some acts were lost. On 2026-12-26 the author decided that the page has one queue for the commands of the tree, the decisions on a Proposal, and the Author Undo. It shows the last state of the Server with the waiting acts on it. One goes at a time. The order of the presses is the order at the Server, also between a text and an act, because ⌘Z can take back only the latest act of the Server. So an act holds the later text until its end.

An act that fails ends only the acts that need its result. An act with no answer goes again with its key, which gives one effect.

The page makes the ids of a new Chapter or Volume, so the author can use the new row before the answer.

## Considered options

- One more rule for each pair. Rejected: the page had 115.
- A library for the state of the Server. Rejected: it orders no acts on different objects.

## Consequences

- An act with no answer can stop later acts for more than two minutes. When the Server never answers, the decisions behind it end too: each one can wait as long.
- The text of the manuscript is not in this queue ([ADR 0167](0167-store-the-unsaved-text-as-the-whole-text.md)).
