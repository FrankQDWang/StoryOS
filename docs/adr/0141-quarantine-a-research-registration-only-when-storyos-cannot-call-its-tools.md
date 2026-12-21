# Quarantine a Research Registration Only When StoryOS Can No Longer Call Its Tools

ADR 0083 compared each input schema of an approved research tool, without its descriptions, with the pinned schema, so on 2026-12-21 one optional input `offset` that the research server added, and that StoryOS does not send, quarantined the research Registration, and no Run had web research. An input schema is now Tool Contract Drift only when a request of StoryOS can fail on it: a property that the Registration sends is absent, the schema of such a property without its descriptions is different, the schema requires a property that a request does not always send, or another top-level keyword that can constrain a request (each keyword but `properties`, `required`, `description`, `title`, `$schema`, and `additionalProperties`) is different without its descriptions. Each other change of an input schema is a recorded change: the call continues, the Worker writes one diagnostic line with the tool name and the observed schema digest, and the operator refreshes the Registration at a convenient time.

## Considered options

- Keep the exact comparison and refresh the Registration at each change of the server. Rejected, because each input that the server adds removes web research until a new release, and the author does not see why.
- Make a quarantined revision active again when a later check finds no drift. Rejected, because a quarantine gives no authority back, and a new revision gets no authority from an earlier one.

## Consequences

- A required property that a request sends only with some intakes, such as the result count of a search, is drift, because a request without it can then fail.
- The diagnostic line records the digest of a public input schema of the server. That digest holds no author text, payload, or secret, so it is the one digest that a span can record under ADR 0047.
- The code keeps no Registration of the quarantined revision `018f0000-0000-7001-8000-0000000e0001`, a recorded exception to ADR 0097. The check: a read-only diagnosis of the personal instance on 2026-12-21 counted the ToolCalls by function and state. The instance holds one research ToolCall in all, a `web_search` call in the state `refused` with `tool_registration_unavailable` (the call of the quarantine), and no `web_fetch` call, so no stored call that can dispatch names the revision. That one call keeps its ToolSpec revision for the panel, and the Agent Trace gives no operation name for it.
