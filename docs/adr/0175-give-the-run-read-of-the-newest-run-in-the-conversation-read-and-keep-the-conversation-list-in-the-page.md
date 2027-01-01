# Give the Run Read of the Newest Run in the Conversation Read, and Keep the Conversation List in the Page

ADR 0115 decided that the panel reads the newest Run in a second request after the Conversation read, because the follow and the controls of that Run need more fields than an earlier exchange. The panel also waited for the list at each open of 历史对话. Each request from the personal instance takes some tenths of a second, so the author waited at each of these clicks ([#2766](https://github.com/FrankQDWang/StoryOS/issues/2766)).

- The Conversation read also gives the Run read answer of its newest Run, and the panel sends no Run read at the open. The code of the Run read makes this part, so the two answers cannot differ. The remaining part of [ADR 0115](0115-give-the-shown-data-of-each-run-in-the-conversation-read.md) stays.
- The page keeps the last answer of the list read, so that it can show the list before a request answers. The Server stays the source: each new answer replaces the kept list.

## Considered options

- Read a Conversation while the pointer is on its row, or keep opened Conversations in the page. Rejected by the author: a small mechanism is sufficient.
- Calculate the changed row of the list in the page after a send. Rejected: the Server owns the label, the order, and the time.
