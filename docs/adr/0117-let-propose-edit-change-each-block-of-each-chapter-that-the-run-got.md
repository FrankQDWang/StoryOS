# Let propose_edit Change Each Block of Each Chapter That the Run Got

A `propose_edit` call could change only a target block of the request: a Block of the Current Chapter, a Block that a Selection Reference covers, or a paragraph that the message names. The author adds a Selection Reference to give the model context, and not to limit the change ([Let the Model Change Each Block of the Project](https://github.com/FrankQDWang/StoryOS/issues/2222), decisions 1 and 2). Thus the model could not change a Block of a Chapter that it read with `read_chapter` or found with a search, also when the request asked for it.

Now the Blocks that a call can change are the target blocks of the request, and each Block of the last Chapter Revision that the Run got of each Chapter. The Run gets a Chapter Revision from the Working text of a request, or from the result of `read_chapter`, `search_manuscript`, or the hybrid search, which show the Block IDs and the Chapter Revision since [#2237](https://github.com/FrankQDWang/StoryOS/issues/2237). A Block of such a Chapter has the last Revision that the Run got as its base, also when a reference of the request gave an earlier one. When the Chapter Head moved after that Revision, the call gives `changed_head`, and the model reads the Chapter again. A Block of a Chapter that the Run did not get gives the refusal `unread_block`, whose result tells the model to read that Chapter with `read_chapter` first. A Block that an unresolved Operation of another Proposal holds gives `not_opened`, as before. The pending candidate and the joinable Blocks keep the rules of ADR 0062 and ADR 0071. A call that changes Blocks of two Chapters opens one Proposal for each Chapter, as before.

The section `Target blocks` of a request lists only the Blocks of the Current Chapter that no other Proposal holds. A Selection Reference stays in the section `Author references`. Its text and its Chapters stay in the Working text as context. The section `Target blocks` does not list a Block of another Chapter. It also does not list a referenced candidate. The call can still change them, because they are in the open set. A message that names paragraphs adds those paragraphs to the context. It does not narrow the targets. The request keeps each open Block of the Current Chapter. The named paragraphs of another Chapter are in the Working text ([#2242](https://github.com/FrankQDWang/StoryOS/issues/2242)).

The Host keeps the Chapters and the Revisions that a manuscript tool result shows on the Model Attempt of the call, in its payload at `shown_chapters`, keyed by the ToolCall. The Host reads the Revisions of a request from its stored Context Assembly record. The Host does not parse the result text: that text is for the model, and its form can change.

## Considered options

- Open each Block of each Chapter of the Project, with the Chapter Head as the base. Not selected: the model then changes text that it did not read, and the base does not show the text that the model saw.
- Parse the result text of the stored ToolCall. Not selected: the form of the text is for the model, and a change of that form changes what the Host opens.
- A new column on the ToolCall. Not selected: the Model Attempt payload already holds the facts of the calls of the attempt, and a column needs a migration and a grant for one more fact.

## Consequences

- A ToolCall that settled before this change has no `shown_chapters` record, so it adds no Chapter to the open set. The targets of the request stay open, so a Run of the earlier stored form settles as before.
- The refusal label `undeclared_block` becomes `unread_block`. A stored ToolCall keeps its label.
- The count limit of the targets is a limit of the request only. The open set can be larger, because it has each Block of each Chapter that the Run got, so the validation of a call refuses only a repeated target.
- The Host instructions still describe a candidate block and a joinable block of the section `Target blocks`. [#2239](https://github.com/FrankQDWang/StoryOS/issues/2239) changes the model text and the mapping version.
