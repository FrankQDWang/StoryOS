# Remove the Host-Created Recovery Draft

The contract specified a Host-created Recovery Draft: when an admitted `ApplyAuthorEdit` settled as `RequiresReconfirmation`, the Host could create a Draft Core Artifact from the retained command body, but no code created one, and its outcome field `recovery_draft_ref` was always empty. StoryOS has no Recovery Draft, no Editor Recovery Creator, and no `recovery_draft_ref`, and the author recovers the text of a `RequiresReconfirmation` settlement from the browser Local Edit Journal through its local recovery panel. A complete delivery needs a new Artifact family with retention, Archive, export, restore, and a Web display for a rare ingress, and the browser-local recovery already keeps the text.

## Considered options

- Keep the field and the column as an always-empty placeholder. Rejected: a reader must then learn a capability that does not exist.

## Consequences

- The recovery-draft parts of `S1-REQ-004`, `S1-EVD-004`, `S2-REQ-005`, and `S2-EVD-005` in the [AI-Independent Editor-First Release Baseline and Handoff Criteria](../foundation/ai-independent-editor-first-release-baseline-and-handoff-criteria.md), and of `S1-EVD-004` in the [Deterministic Verification and Failure-Recovery Gates](../foundation/deterministic-verification-and-failure-recovery-gates.md), do not apply.
