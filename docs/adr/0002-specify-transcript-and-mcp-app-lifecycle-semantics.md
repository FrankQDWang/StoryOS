# Specify Transcript and MCP App Lifecycle Semantics

An MCP App in a transcript is an immutable, reproducible App View Artifact plus disposable sandbox Instances. The App, its iframe, its MCP server, and its browser storage are never transcript truth or creative authority, because runtime memory is not durable, and a mutable `ui://` resource would rewrite history when its server changes. Each App operation enters StoryOS again through its normal Host, AgentRun, Tool Gateway, Proposal, and Acceptance boundaries, because an earlier grant is not authorization. No code implements the MCP App yet.

## Considered options

- Restore an iframe, DOM, or browser storage on replay. Rejected, because runtime memory is not safe replay state.
- Garbage collection as revocation. Rejected, because it does not stop a stale consumer.

## Consequences

- The Host admits the executable bytes for one exact Instance directly before they go into the sandbox. An earlier check of the loader does not authorize the execution.
- A `ui/message` request is never author speech. It makes a transcript command only after an author confirmation.
- A `ui/update-model-context` request gives only a bounded contribution with its source, and a later Run gets it only through Context Assembly.
- The Host stores the close of an Instance before it removes the sandbox, and gives the App a limited time to end. It records an end without this as not normal.
- The end of an Instance does not cancel an App Action that StoryOS accepted.
