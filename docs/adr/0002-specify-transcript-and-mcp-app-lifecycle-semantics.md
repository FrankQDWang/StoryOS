# Specify Transcript and MCP App Lifecycle Semantics

A transcript-embedded MCP App is an immutable, reproducible App View Artifact, with `Prepared` and `Terminal` Revisions, plus disposable sandbox Instances; the App, its iframe, its MCP server, browser storage, and the live bridge are never transcript truth or creative authority. Each new App operation enters StoryOS again through its normal Host, AgentRun, Tool Gateway, Proposal, and Acceptance boundaries, because runtime memory is not durable truth, a mutable `ui://` resource would rewrite history when its server changes, and a historical capability snapshot or Run Grant is not authorization. No code implements the MCP App yet.

## Considered options

- Restoring an iframe, DOM, heap, browser storage, or callback map on replay. Rejected, because runtime memory is not durable truth or safe replay state.
- `WeakRef` or cache eviction as revocation. Rejected, because garbage collection does not fence a stale consumer or a strong reference.

## Consequences

- Immediately before executable App bytes cross the sandbox boundary, the Host admits them for one exact Instance against the current eligibility generation. A Loader check does not authorize execution.
- A `ui/message` request of an App creates a transcript command only after an author confirmation. It is never author speech because the App requested it.
- The Host persists the intent to close an Instance, gives a cooperative teardown a bounded grace period, and then removes the listeners, revokes the handles, and destroys the sandbox. The end of an Instance does not cancel an accepted App Action or its AgentRun.
- Each lifecycle transition of an App View, an Instance, a delivery, and an App Action has its own named durable event. A storage or protocol adapter can namespace its serialization, but it does not merge or rename these events.
