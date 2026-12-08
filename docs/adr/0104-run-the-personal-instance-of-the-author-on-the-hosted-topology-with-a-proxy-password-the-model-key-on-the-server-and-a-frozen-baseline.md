# Run the Personal Instance of the Author on the Hosted Topology With a Proxy Password, the Model Key on the Server, and a Frozen Baseline

The proof of the product position (ADR 0096) is that the author writes the own novel in StoryOS, and no instance that keeps its data existed: each database was disposable, the product has no login, and a change of a migration file made each existing database refuse to start. The personal instance of the author is the first deployment that holds data, on the topology of ADR 0022, with HTTP Basic authentication at Caddy in place of a login, the model key in the env file of the Worker, and a frozen baseline with an upgrade edge in Storage Activation. The author wanted the hosted topology at once and not an instance on the Mac, a password at the proxy is much less work than a login for one author, and the novel must stay through each later package that changes a table.

## Considered options

- An instance on the Mac of the author first. Refused by the author, who wanted the hosted topology at once.
- A login in the product. It is the correct answer for a product with other users, but for one author it is much more work than a password at the proxy, and ADR 0022 refused the authentication service of the vendor.
- A private network in place of a public origin. Each device of the author would need a client program, and the Server would still need an `https` origin with a DNS name.
- An instance that stays at one package version. Each fix that changes a table would then be out of reach, or the novel would be lost.
- A Project archive as the upgrade path. Project Restore does not exist.

## Consequences

- An instance that holds data has no public origin without a password at the proxy. This changes the public HTTPS profile of ADR 0023 for this deployment.
- Only the author puts the database password, the proxy password, and the model key into their files on the instance, and no agent reads those files.
- The real model route on the VPS stays for the personal use of the author (ADR 0048). A commercial use needs another route and a new ADR.
- These stay open: a login product, a second User, and each form of access for other people; the hosted recovery acceptance of ADR 0021 and the controlled-cloud handoff (`PASS-CLOUD`); and Project Restore, because the daily dump is a backup of the whole database. A paid plan with provider backups does not replace the daily dump.
