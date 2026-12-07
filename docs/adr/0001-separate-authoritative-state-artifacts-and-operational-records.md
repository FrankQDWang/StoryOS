# Separate Authoritative State, Artifacts, and Operational Records

StoryOS keeps author-owned Authoritative State, inspectable Artifacts, and Operational Records as three separate spaces, and not as one object with a changing authority level. Agent, Tool, MCP, and extension output stays non-authoritative: only a StoryOS Core Proposal that the author accepts, or a narrow direct author command, changes Authoritative State. This keeps assistance inspectable and provenance durable, and it gives no status change and no third-party handler a second write path.

## Considered options

- A universal Artifact whose `authority_level` changes from draft to canonical. Rejected, because it mixes workflow, confidence, approval, locking, and truth.
- Acceptance handlers that an extension defines. Rejected, because a third-party schema could bypass the domain invariants of StoryOS.
