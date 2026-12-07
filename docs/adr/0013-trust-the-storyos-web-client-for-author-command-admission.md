# Trust the StoryOS Web Client for Author Command Admission

Release 1 trusts only the exact controlled StoryOS Web Client build, with its accepted client-contract and security-policy identities and its current protected Client Session Binding, to submit author-owned commands; rendered or imported content, model, Tool, MCP, or App output, browser extensions, and browser-local stores are outside that trust. The Server binds the User, the Project Scope, the session, the command digest, the targets, the expected Heads, a nonce, and one terminal settlement in one `AuthorCommandAdmission`. This keeps the browser editor responsive, and it proves only an exact submission of the protected client, not a human gesture, a trusted display, or user presence.

## Consequences

- An Acceptance refusal before Admission that the store can bind to its Challenge and Proposal keeps one bounded, sanitized Pre-Admission Refusal Record, so that the author can inspect the refusal after a reload. A new explicit attempt needs a new Challenge.
- The Challenge rate profile of the `shared` class bounds the number of new refusal records in each window.
