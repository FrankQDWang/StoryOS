# Specify Transcript and MCP App Lifecycle Semantics

A transcript-embedded MCP App is an immutable, reproducible App View Artifact, with `Prepared` and `Terminal` Revisions, plus disposable sandbox Instances. The App, its iframe, its MCP server, browser storage, and the live bridge are never transcript truth or creative authority, because runtime memory is not durable truth, and a mutable `ui://` resource would rewrite history when its server changes. Each new App operation enters StoryOS again through its normal Host, AgentRun, Tool Gateway, Proposal, and Acceptance boundaries, because a historical capability snapshot or Run Grant is not authorization; no code implements the MCP App yet.

## Considered options

- Restoring an iframe, DOM, heap, browser storage, or callback map on replay. Rejected, because runtime memory is not durable truth or safe replay state.
- `WeakRef` or cache eviction as revocation. Rejected, because garbage collection does not fence a stale consumer or a strong reference.

## Consequences

- An App UI Resource Revision also binds the version and the trust identity of its server or connector, and the evidence of its fetch and its validation.
- Immediately before executable App bytes cross the sandbox boundary, the Host admits them for one exact Instance against the current eligibility generation. A Loader check does not authorize execution.
- A `ui/message` request of an App creates a transcript command only after an author confirmation. It is never author speech because the App requested it.
- A `ui/update-model-context` request creates only a bounded, attributed contribution for the requesting Instance. A later Run can include it only through Context Assembly.
- The Host persists the intent to close an Instance, gives a cooperative teardown a bounded grace period, and then removes the listeners, revokes the handles, destroys the sandbox, and abandons the remaining deliveries of the Instance. A timeout or a loss of the Host process records an unclean terminal outcome. The end of an Instance does not cancel an accepted App Action or its AgentRun.
- Each transition below has its own named durable event. A storage or protocol adapter can namespace its serialization, but it does not rename, merge, or collapse these events. Each event binds the owning identity, the exact Project Scope when the event bears a Project, the expected prior state or sequence, an idempotency key, the causation and correlation identities, a timestamp, and controlled payload references.

| Command or decision | Durable event or record |
| --- | --- |
| prepare an App View | `AppViewPreparedReceiptRecorded`, `AppViewArtifactPreparedRevisionCreated` |
| publish a terminal View | `AppStaticFallbackPersisted`, `AppViewArtifactTerminalRevisionCreated`, `MessageReplacementRecorded` |
| change execution eligibility | `AppUIResourceExecutionEligibilityChanged` with new fencing generation |
| admit bytes or a derivative at the renderer | `AppUIExecutionAdmitted` or `AppUIExecutionDenied` |
| create and initialize an Instance | `AppViewInstanceCreated`, `AppViewInitializationStarted`, `AppViewInstanceNegotiated` |
| decide interactive replay | `AppReplayCompatibilityDecided` |
| enter Ready or Terminal | `AppViewInstanceReady`, `AppViewTerminationRequested`, `AppViewInstanceTerminated` |
| create or settle Tool data delivery | `AppViewDeliveryCreated`, `AppViewDeliveryDispatched`, `AppViewDeliveryAbandoned` |
| receive a semantic bridge request | `AppActionRequested` |
| route and settle an App action | `AppActionRouted`, `AppActionSettled` |
| create or settle an App response delivery | `AppActionResponseDeliveryCreated`, `AppActionResponseDispatched`, `AppActionResponseAbandoned` |
| invalidate resource derivatives | `AppUIDerivedDataInvalidated` with Resource Revision and prior generation |
