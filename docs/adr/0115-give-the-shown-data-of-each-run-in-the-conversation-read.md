# Give the Shown Data of Each Run in the Conversation Read

The panel opened an earlier Conversation with one Conversation read and then one Run read for each Run, so on the personal instance a Conversation of 41 Runs sent 41 Run reads of 442 KB in all, and the open took 12.3 s. The Conversation read gives, for each Run of its answer, the data that the panel shows for an earlier exchange and no other data of the Run (for example no context and no Model Attempt), from the same reads as the Run read. One set-based query for all the Runs was rejected because it is a second implementation of each read, so the two answers could differ. The newest Run needs more fields for its follow and its controls, and [ADR 0175](0175-give-the-run-read-of-the-newest-run-in-the-conversation-read-and-keep-the-conversation-list-in-the-page.md) gives them in the same answer.

## Consequences

- A change of what the panel shows for an earlier exchange changes the Conversation read too.
