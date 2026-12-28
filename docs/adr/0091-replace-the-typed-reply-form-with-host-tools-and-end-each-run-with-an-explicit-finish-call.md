# Replace the Typed Reply Form With Host Tools and End Each Run With an Explicit Finish Call

The model gave its result as one JSON object in the message text, and a result that failed its validation gave the model no reason. Now the model calls Host Tools, which StoryOS executes in its own process: `propose_edit`, `submit_research`, and `finish`. A call that fails its validation is a refused ToolCall whose result gives the reason, so the model can correct it. [ADR 0111](0111-end-a-run-at-the-response-with-the-finish-call-and-take-the-final-answer-from-its-argument.md) gives the ends of a Run.

## Considered options

- A Tool that stops the Run, for example a `propose_edit` call that ends the turn. Rejected: its call has no output, so the next Run cannot continue from that response.
- A Tool that asks the author a question. Rejected: the panel shows a question as text, the same as an answer.
- One result kind for each Run. Rejected by the author on 2026-11-13: the model decides what a Run gives, and the panel shows each result.
