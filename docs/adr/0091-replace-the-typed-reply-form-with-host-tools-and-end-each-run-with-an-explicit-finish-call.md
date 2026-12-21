# Replace the Typed Reply Form With Host Tools and End Each Run With an Explicit Finish Call

The model gave its result as one JSON object in the message text, and a prose change or a research synthesis that failed its validation gave the Run no result with no reason for the model, while web research already used native function calls. The typed reply form goes: the model calls the first Host Tools, Tools that StoryOS executes in its own process with no Destination Attempt of the ToolCall (`propose_edit`, `submit_research`, and `finish`), and a call that fails its own validation is a refused ToolCall whose result gives the reason, so that the model can correct the call. Before its last RunStep, a Run of the author or a Subrun does not end at a text with no `finish` call, and it ends at a `finish` call that counts, because the author decided that a sentence that the model writes between two calls must not end the Run by accident (ADR 0111 gives the end of a Run at a `finish` call and at the last RunStep). [ADR 0142](0142-end-a-run-at-a-text-with-no-function-call-and-keep-internal-names-out-of-the-answer.md) replaces this rule: a complete response with a text and no function call now ends the Run.

## Considered options

- A Tool that stops the Run, for example a `propose_edit` call that ends the turn. Rejected: its call has no output, so the next Run cannot continue from that response, and the model does not read its own Proposal.
- A Tool that asks the author a question. Rejected: the panel shows a question as text, the same as an answer.
- A fallback for a route that does not enforce `tool_choice`: one Host sentence, and a second text with no `finish` call is the final answer. Rejected: a second text must not end the Run by accident.
- One result kind for each Run, a Proposal first. Rejected by the author on 2026-11-13: the model decides what a Run gives, and the panel shows each result of the Run in its order.
