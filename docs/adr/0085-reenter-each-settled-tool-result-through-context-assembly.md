# Reenter Each Settled Tool Result Through Context Assembly

A Run completed when its ToolCalls settled, and the model never read a result. Now each settled ToolCall goes through Context Assembly, and a request sends its output as a `function_call_output` item. The model must read it as data in the output of its own call, never as an author request or an instruction. A second delivery never starts a second Tool exchange, because that is a second external read with a second disclosure.

## Considered options

- Each earlier output again in each later request. Rejected for a request with a prior response, because that response already holds the earlier items. A full input sends them all.
- A new Provider conversation when the Chapter changed during the Tool exchange. Rejected, because the request can send the current input again before the outputs and say that it replaces the earlier one.
- `tool_result` under the second grant scope. Rejected, because a stored grant keeps the meaning that it had when the author accepted it. It needs the scope `project_writing_assistance_v3`.
