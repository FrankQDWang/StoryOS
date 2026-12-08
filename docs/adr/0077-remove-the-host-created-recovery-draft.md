# Remove the Host-Created Recovery Draft

The contract specified a Host-created Recovery Draft: when an admitted `ApplyAuthorEdit` settled as `RequiresReconfirmation`, the Host could create a Draft Core Artifact from the retained command body, but no code created one, and its outcome field `recovery_draft_ref` was always empty. StoryOS has no Recovery Draft, no Editor Recovery Creator, and no `recovery_draft_ref`, and the author recovers the text of a `RequiresReconfirmation` settlement from the browser Local Edit Journal through its local recovery panel. A complete delivery needs a new Artifact family with retention, Archive, export, restore, and a Web display for a rare ingress, and the browser-local recovery already keeps the text.

## Considered options

- Keep the field and the column as an always-empty placeholder. Rejected: a reader must then learn a capability that does not exist.
