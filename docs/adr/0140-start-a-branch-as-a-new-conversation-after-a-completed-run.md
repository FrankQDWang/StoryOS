# Start a Branch as a New Conversation After a Completed Run

The author can continue from a Run that is not the newest one, or that has a later answer that the author does not want. The first message of such a branch makes a new Conversation whose first Run has that Run before it ([ADR 0137](0137-store-the-run-before-each-run-of-the-author-and-read-a-conversation-by-its-path.md)). A branch copies no row and changes nothing in the original Conversation, and the Server stores nothing of it before the first message.

The Run must have an answer text or an accepted suggestion or research result, because the first request of the branch sends the earlier turns, as many as the context limit permits. That request has no prior response, because StoryOS never continues a response of another Conversation.

## Consequences

- When the answer of the command is lost and the author sends the message again, a second branch exists. This is accepted: the second request is a new message, and the history list shows the first branch.
- A branch has its own Memory settings, as each new Conversation.
