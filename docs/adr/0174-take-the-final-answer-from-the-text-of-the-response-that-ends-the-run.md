# Take the Final Answer From the Text of the Response That Ends the Run

The author could read one answer two times. The model wrote it as text beside `finish` and again in the argument `answer`. The author decided that the text is the answer ([#2762](https://github.com/FrankQDWang/StoryOS/issues/2762)).

- In a Run of the author, `finish` has only the list `used_memory`. The text of the response that ends the Run is its final answer. The text of each other response is a Work Note or a Kept Text ([ADR 0176](0176-keep-each-text-for-the-author-at-its-place.md)).
- `finish` with no text ends the Run only after StoryOS accepted a suggestion or a research result of that Run after the last Steering Input that it read. Else StoryOS refuses the call, and the model writes the answer in one more request. The author accepts this cost. A later request gives the summary of the last accepted result for a turn with no text.
- The text stays at the first ToolCall of its response. One reader takes the answer from the argument of a stored earlier Run, and else from that text.
- A Subrun keeps the argument, because no author reads its text.

## Considered options

- Compare the two texts and drop one. Rejected: they can differ by a few words.
- Write the text into the stored arguments. Rejected: the model did not give them.
- End the Run at each `finish` with no text. Rejected: the author then gets no answer.
