# Make Web Research Available in Each Project Without an Enablement Switch

In Stage 5, one switch of the author enabled web research for a Project, but the author never asked for that switch, and the model destination already binds with no action of the author (ADR 0048). Each deployment that offers a model destination offers research, and the configuration of the research destination by the operator is the consent, so no author action and no Project setting enables or disables research. `createAgentRun` makes the research records of the Project current in its own transaction when the deployment offers an active research Registration, and the panel still shows each search and each page read after the fact.

## Considered options

- Keep the switch, on by default. Rejected: the author asked for no switch, and a switch that is on by default still needs a command, a table, and a state that no author uses.
- A separate Host command before the first Run. Rejected: it adds a second command and a second Receipt for each new Project, and the model binding already settles inside `createAgentRun`.
- A setting of the author that turns research off. Rejected: the author did not ask for it, and a later need for it needs a new ADR.
