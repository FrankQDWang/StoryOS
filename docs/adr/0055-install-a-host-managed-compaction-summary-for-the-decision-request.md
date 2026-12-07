# Install a Host-Managed Compaction Summary for the Decision Request

The stored chain of a continued Conversation grows with each turn up to the window of the destination, and the Agent Plan route has no native compaction that a profile can qualify. Before a decision request, the Host can send one summary request with the Purpose `active_context_compaction` and the prior response reference, install the summary as the first item of a new Context Assembly, and send the decision request with no `previous_response_id`, so that its response starts a new chain. The summary request and the later request keep the Decision position of the RunStep, because Steering Input uses that position.

## Considered options

- Compaction after the decision. Rejected, because the installed summary then had no real request, and the next Run started from the full chain again.
- A summary that continues the chain. Rejected, because the later request would then send the full chain and the summary together.

## Consequences

- The semantic preservation of a summary is unknown, and each compaction record says so.
- The grant scope `project_writing_assistance_v2` names the compaction Purpose and the summary source class.
