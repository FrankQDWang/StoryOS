# End a Run at the Response With the Finish Call

After the `finish` call, a Run of the author or a Subrun made one more model request, although the call held the complete answer. Such a Run now has three ends:

- The response with the `finish` call that counts. The argument `answer` of a Subrun is its final answer, and [ADR 0174](0174-take-the-final-answer-from-the-text-of-the-response-that-ends-the-run.md) gives the answer of a Run of the author.
- A complete response with no function call and a usable answer as its text, not empty and not a refusal. The route does not enforce `tool_choice: "required"`: the model gave such a response in 5 of 87 requests, and the author then waited for a second copy.
- The last RunStep, whose request has `tool_choice: "none"`.

After a response with no text and no function call, the next request of a Run of the author has one Host sentence, because a request cannot be empty. A background Run does not end in these ways.

## Considered options

- `tool_choice: "auto"` before the last RunStep. Rejected: more texts with no call then end a Run.
- A check or a cut of a long answer by the Host. Rejected by the author: the Host does not change the text of the model.

## Consequences

- Only `finish` gives the list of used Memory Entries, so a Run that ends at a text marks none.
