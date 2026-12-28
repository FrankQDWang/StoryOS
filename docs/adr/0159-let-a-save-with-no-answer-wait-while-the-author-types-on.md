# Let a Save With No Answer Wait While the Author Types On

A save with no answer, and 240 inputs behind it, stopped the editor. The author decided on 2026-12-25 that a save with no answer is a wait: the text is safe in the browser, the author types on, and the page tries again by itself. An answer that refuses the text, or a browser that cannot store it, does not stop the editor either ([ADR 0158](0158-put-text-that-a-tab-cannot-save-into-the-recovery-list-and-go-on.md)).

No answer is no proof, because the save can still arrive. So the page sends the same request again with the same idempotency key, and the key gives one effect. Before the page puts the text at another place, it closes the key at the Server, because only that answer proves that the save can never apply. An Author Undo needs no close, because the page never puts it at another place. Its tries are the ones of a command ([ADR 0164](0164-one-queue-for-the-acts-of-the-author.md), rule 16).

## Considered options

- A line that tells the author of the lost network. Rejected: the save sign shows the state, and the author can do nothing about it.

## Consequences

- An answer that is not from StoryOS, for example a `429` or a page of a proxy, is no answer.
- After a load, one ⌘Z takes back one save, which can have all the input that waited together.
