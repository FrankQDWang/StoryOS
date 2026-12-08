# Give the Shown Data of Each Run in the Conversation Read, and Read Only the Newest Run at the Open of a Conversation

The panel opened an earlier Conversation with one Conversation read and then one Run read for each Run, so on the personal instance a Conversation of 41 Runs sent 41 Run reads of 442 KB in all, and the open took 12.3 s. The Conversation read gives for each Run of its answer the data that the panel shows for an earlier exchange and no other data of the Run (for example no context, no Model Attempt, no usage, no evidence, and no Run Preview), with the reads of the Run read in two groups for all the Runs in one read-only transaction, and at the open of a Conversation the panel sends a Run read only for the newest Run. One set-based query for all the Runs was rejected because it is a second implementation of each read, so the two answers could differ, and the newest Run keeps its Run read because its follow and its controls need fields that the Conversation read does not give.

## Consequences

- A change of what the panel shows for an earlier exchange changes the Conversation read too.
