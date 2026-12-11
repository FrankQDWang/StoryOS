# Recover an Unknown Continuation Attempt by Retrieval and One Bounded Successor

The retrieval and the one automatic successor of an unknown Model Attempt existed only at Decision position 0, so an unknown outcome on a continuation RunStep made the Run wait, and the author lost the research turn with its long synthesis stream. The Host recovers an unknown continuation Attempt as at position 0: first, when the Attempt kept a response reference and the pinned Registration qualifies retrieval, one Retrieve of the stored response, and when the outcome stays unknown, at most one automatic successor with the same request, only after a check of each ToolCall of the Run for an unresolved effect, and otherwise the Run waits with `outcome_unknown` or pauses with the successor reason; retrieval alone is not sufficient, because the route returns `404` for a stream that broke before its terminal event (ADR 0057). When the successor settled the last response of a Run and the Run completed, the next Run of the Conversation continues from the response of the successor: it is the last response of the Conversation at the provider and in the Host records.

## Considered options

- A resume in the same Conversation. Rejected: it loses the synthesis of the turn, and it changes the chain rule of ADR 0033.
- The status quo with a clearer sentence. Rejected: each lost turn repeats the research exchanges and the long synthesis stream.
