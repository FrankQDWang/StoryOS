# Quarantine a Research Registration Only When StoryOS Can No Longer Call Its Tools

ADR 0083 compared each input schema of a research tool exactly. On 2026-12-21 the server added one optional input that StoryOS does not send, so the Registration was quarantined, and no Run had web research. An input schema is now Tool Contract Drift only when a request of StoryOS can fail on it. Each other change is only recorded: the call continues, the Worker writes one diagnostic line, and the operator refreshes the Registration later.

## Considered options

- The exact comparison, with a refresh at each change of the server. Rejected, because each new input removes web research until a new release, and the author does not see why.
- Make a quarantined revision active again when a later check finds no drift. Rejected, because a quarantine gives no authority back.

## Consequences

- The digest of the schema in the diagnostic line holds no author text and no secret, so it is the one digest that a span can record (ADR 0047).
