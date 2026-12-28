# End a Run at the Response With the Finish Call and Take the Final Answer From Its Argument

A Run of the author and a Subrun ended with one more model request after the `finish` call, although the call held the complete answer in each of the 12 Runs of that form in a probe. A Run now ends at the response with the `finish` call that counts, and its argument `answer` is the final answer.

A complete response with a text and no function call also ends the Run, and that text is the final answer. The model gave such a response in 5 of 87 requests, and the author then waited for a second copy of the answer.

## Considered options

- The text beside the `finish` call as the answer. Rejected: 8 of the 12 Runs had none.
- `tool_choice: "auto"` before the last RunStep. Rejected: the model can then write more texts with no call, and each one ends the Run.
- A check or a cut of a long answer by the Host. Rejected by the author: the Host does not change the text of the model. Thus the Host also removes no internal name.

## Consequences

- A response with a text and no function call ends the Run also when it is not an answer.
- Only `finish` gives the list of the used Memory Entries, so a Run that ends at a text marks none.
