# Fence an Interrupted ToolCall and Classify It from Retained Records

The MCP transport has no remote abort, and the Exa server has no operation that tells whether a call ran, so the Host can neither stop a call that left nor reconcile an unknown call later. A Run cancel, or the next claim after a lost Run Lease, writes a fence on each dispatched ToolCall of the Run and settles it `unknown`, which means that the call may have run and is not a failed call, and the Host never sends that ToolCall again. The class of a ToolCall comes only from its retained row (its state, the settlement of its Destination Attempt, and a kept late observation), and the fence does not wait for the Worker, because a Worker that crashed never reports.

## Considered options

- Discard a result that arrives after the fence. Rejected, because the result proves the disclosure and the read, and AP-14 of the threat model keeps such evidence for reconciliation.
- Make a late result the result of the ToolCall. Rejected, because the Run was cancelled or continued without it, and a later rebuild would show a result that the model never read.
- Keep only the digest of the late text. Rejected, because the retention contract keeps destination and effect evidence until inspection ends, and a digest alone cannot be inspected.
