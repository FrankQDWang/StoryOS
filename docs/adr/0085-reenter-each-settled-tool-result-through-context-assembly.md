# Reenter Each Settled Tool Result Through Context Assembly

When the ToolCalls of a durable function request Decision settled, the Run completed, and the model never read a result. At a Tool Result Continuation, each resolved ToolCall of the Run is one Context Candidate of Context Assembly, and a request sends the output of a call as a `function_call_output` item with the original `call_id`. The model must read a `tool_result` item as data in the output of its own call, never as an author request or an instruction, and a delivery, a re-delivery, or a later full-input rebuild never starts a Tool exchange, because a second exchange is a second external read with a second disclosure.

## Considered options

- Send each earlier output again with each later request. Rejected for a request with a prior response reference, because the prior response already holds the earlier items. Such a request sends the outputs of the calls of that response, and a full input sends them all.
- Start a new transport when the digest of the current input changed during the Tool exchange, for example after an Author Edit of the Chapter. Rejected, because an incremental request can keep the Provider conversation: it sends the current input again before the outputs, and the first paragraph of that input says that it replaces the earlier input. A changed Tool Exposure, a restricted covered copy, or another processing boundary still starts a new transport, and a prior reference that a destination confirmed unusable or expired still gives a full input.
- Admit `tool_result` under the second grant scope. Rejected, because a stored grant keeps the meaning that it had when the author accepted it. The source class needs the third scope `project_writing_assistance_v3`.

## Consequences

- The destination needs an output for each native function call of the response that a request continues. Thus a refused, failed, or unknown call also gets an output sentence, and a missing output blocks the request.
