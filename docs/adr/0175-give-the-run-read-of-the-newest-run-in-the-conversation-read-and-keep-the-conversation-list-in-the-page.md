# Give the Run Read of the Newest Run in the Conversation Read, and Keep the Conversation List in the Page

At the open of a Conversation, the panel sent one Conversation read and then a Run read of the newest Run ([ADR 0115](0115-give-the-shown-data-of-each-run-in-the-conversation-read-and-read-only-the-newest-run-at-the-open-of-a-conversation.md)). At the open of 历史对话, it first waited for the list. Each request from the personal instance takes some tenths of a second, so the author waited at each click ([#2766](https://github.com/FrankQDWang/StoryOS/issues/2766)).

- The Conversation read also gives the Run read answer of its newest Run. The code of the Run read makes it, so the two answers cannot differ. The panel sends no Run read at the open. This replaces the last part of the decision of ADR 0115. The Run read does not change.
- The page reads the Conversation list one time after the reads of its load, and keeps it. 历史对话 and the line 上次的对话 show the kept list at the click. Each open of 历史对话 and each admission of a Run reads the list one more time. A failed read keeps the kept list.

## Considered options

- Read a Conversation while the pointer is on its row, or keep opened Conversations in the page. Rejected by the author: a small mechanism is sufficient.
- Calculate the changed row of the list in the page after a send. Rejected: the Server owns the label, the order, and the time.
