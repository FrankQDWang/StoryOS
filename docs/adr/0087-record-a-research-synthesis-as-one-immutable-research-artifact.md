# Record a Research Synthesis as One Immutable Research Artifact

A research Run captured Source Snapshots and Source Gaps, but nothing recorded what the research found, which source supports which statement, or which requested page was not available. The model gives a research synthesis, a summary and claims in which each claim cites a Source Snapshot revision or a Source Gap that its AgentRun captured before the response of the call, and the Host records a valid synthesis of the first `submit_research` call of a response, when the Run has no Artifact yet, as one immutable Research Artifact with its lineage. A citation names the identity of a revision and not its locator, because two revisions of one URL have one locator, and one invalid claim refuses the whole synthesis, so that no partial edit of the model output looks like its reply.

## Considered options

- Give the model the citable identities in the Host instructions. Rejected: the instructions are not data of one result, and a long list would cross the instruction bound. The identities come with the result that captured them.
- Classify the support of each citation in the Host. Rejected: the Host has no reliable method for it, so the panel shows no support, conflict, or quality classification.
