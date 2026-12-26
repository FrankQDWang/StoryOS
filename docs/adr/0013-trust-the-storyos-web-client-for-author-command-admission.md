# Trust the StoryOS Web Client for Author Command Admission

Release 1 trusts only the exact controlled StoryOS Web Client build, with its accepted client-contract and security-policy identities and its current protected Client Session Binding, to submit author-owned commands; rendered or imported content, model, Tool, MCP, or App output, browser extensions, and browser-local stores are outside that trust. The Server binds the User, the Project Scope, the session, the command digest, the targets, the expected Heads, and one terminal settlement in one `AuthorCommandAdmission`. This keeps the browser editor responsive, and it proves only an exact submission of the protected client, not a human gesture, a trusted display, or user presence.

## Consequences

- An Acceptance refusal before Admission writes no row ([ADR 0165](0165-admit-each-command-with-no-command-challenge.md)). The Pre-Admission Refusal Records of earlier releases stay readable.
