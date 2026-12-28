# Run the Personal Instance of the Author on the Hosted Topology With a Proxy Password, the Model Key on the Server, and a Frozen Baseline

The proof of the product position (ADR 0096) is that the author writes a novel in StoryOS, so an instance must keep its data. The personal instance of the author runs on the topology of ADR 0022, with a password at the Caddy proxy in place of a login and the model key in the env file of the Worker. The migration baseline is frozen, and Storage Activation has an upgrade edge, so the novel stays through each later package that changes a table.

## Considered options

- First an instance on the Mac of the author. Refused by the author, who wanted the hosted topology.
- A login in the product. Rejected: it is too much work for one author.
- A private network in place of a public origin. Rejected: each device of the author would need a client program.

## Consequences

- A paid plan with provider backups does not replace the daily dump.
- An instance that holds data has no public origin without a password at the proxy.
- Only the author puts the database password, the proxy password, and the model key on the instance, and no agent reads those files.
- A login, a second User, Project Restore, the hosted recovery acceptance of ADR 0021, and the controlled-cloud handoff (`PASS-CLOUD`) stay open.
