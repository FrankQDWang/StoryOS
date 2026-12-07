# Compact at 80 Percent of the Model Window After the Output Bound

Different models have different windows, and the route documents no query for the window. A Model Capability Profile can record the documented window of its model, and the compaction threshold is a rule and not a stored number: 80 percent of the window after the output bound of the use binding, so a new Registration with another window changes the threshold with no change of the rule. When a requested compaction does not install and the expected input reaches the window after the output bound, or when the destination rejects an input as too long, the AgentRun refuses with `conversation_too_long`, and the author sees one sentence that asks for a new conversation.

## Considered options

- A threshold that counts the output bound in the window. Rejected, because a request near the window then has no room for its output.
- A runtime query for the window. Rejected, because the route documents none.

## Consequences

- The expected input counts the new text with the Token Counting Profile of StoryOS, which counts Unicode scalars, and the Provider can count more tokens for the same text. The margin of 20 percent covered this difference in the measured run.
