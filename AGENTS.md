# StoryOS repository instructions

This file is the operating-rule source for every agent client. Codex reads it directly. Claude Code reads it through `CLAUDE.md`, which imports only this file.

## Rules

- **New rule:** put an operating rule in this file and a coding rule in [CODING_STANDARDS.md](CODING_STANDARDS.md). A nested `AGENTS.md` holds only the boundaries and commands of its subtree.
- **Authority:** the code and the tracked generated contracts are the source of truth for what StoryOS does. An ADR under `docs/adr/` gives the reason for a decision. The current Wayfinder map is the index of the product destination and the planning frontier.
- **Memory:** repository files and tracked design artifacts are the source of truth. Conversation history and agent client memory are supporting context only.
- **Decisions:** record a spoken deployment, hosting, or vendor decision as an ADR in the same session. A spoken premise that no ADR records is not a decision. The files under `deploy/personal-instance/` give the current production topology, and ADR 0022 gives its reason.
- **User changes:** preserve unrelated user changes exactly as you find them.
- **Language:** write all repository text in ASD-STE100 Simplified Technical English: code, comments, documentation, commit messages, GitHub Issues, and pull requests. Research reports under `docs/research/` are evidence records. The text of a Skill fixture package under `fixtures/skill-packages/` is test data, and this rule does not apply to it. The text of the Memory calibration sample under `fixtures/memory-calibration/` is test data, and this rule does not apply to it. The writer text of a continuation case under `fixtures/continuation-cases/` is test data, and this rule does not apply to it. Talk to the user in Simplified Chinese.
- **Reports:** a report to the author starts with the items that wait for the author: the number, then each item. Each item is complete in each report: what it is, what the author sees with each choice, the cost, and the recommendation. An item does not refer to an earlier report. An item that the agent can decide is not in the list. When no item waits, the report says so. A report uses the words of the product, and it explains each finding label and internal term in one line. Each question to the author is in Simplified Chinese, also in the question box and its buttons.
- **Glossary and domain:** use the terms of [GLOSSARY.md](GLOSSARY.md), and read only the area files that you need. Before domain exploration or design, read [Domain docs](docs/agents/domain.md).
- **Checks:** use the StoryOS-owned repository commands. After each product or test edit, run `make check-fast`. Open a pull request after `make check-fast` passes. The executor runs no review: the coordinator runs one cross review, and there is no second review. After the fixes of its findings, merge the current base, run `make check` one time on that clean head, and put its Check Evidence Line in the body. `make check` runs the tests of the changed area, and the executor names the flow tests of that area. `make check-full` runs each test, one time before an install on the personal instance ([ADR 0070](docs/adr/0070-verify-locally-with-one-check-command-and-keep-github-checks-cheap.md)).

## Delivery

- **Delivery:** read [Delivery](docs/agents/delivery.md) before you claim, implement, review, or merge a ticket. It gives the roles, the branches, the ticket life cycle, the cross review, and the templates.
- **Issue tracker:** use GitHub. Read [Issue tracker](docs/agents/issue-tracker.md) before you publish a ticket or change the Wayfinder map. Map a triage role with [Triage labels](docs/agents/triage-labels.md).
- **Live run evidence:** put the raw evidence of a live model run on a Git tag `evidence/<name>-<date>`, and not in `main`. The tag has the request payloads, the ToolCalls, the plan, and the logs. It has no database dump and no Project Export Archive. "Live model requests" in [Delivery](docs/agents/delivery.md) gives the steps.
- **Merge gate:** merge only when the GitHub `verify` check passes, a Check Evidence Line of `make check` or `make check-full` names the pull request head or its tree, and the acceptance comment of the coordinator names the head, by the merge gate of [Delivery](docs/agents/delivery.md). Only the coordinator merges.

## Code and references

- **Coding standards:** read [CODING_STANDARDS.md](CODING_STANDARDS.md) before you change Rust code, a test, a generated artifact, or a contract, and before a review.
- **UI standards:** before you change a surface of the Web Client, read [UI standards](docs/design/ui-standards.md). It owns the values, the common parts, and the form of each surface, and a new value or part needs a decision of the author.
- **Project commands:** a new project command settles through the command sequence and declares its profiles. A new Forward command kind declares its Author Undo Disposition (ADR 0076).
- **Reference material:** `.reference/` is local-only, Git-ignored reference material. Keep it out of Git and out of the Cargo workspace, build, test, package, release, and runtime. Edit a reference only when a task refreshes it.
- **Own design:** learn from upstream patterns, and design StoryOS around its domain. Do not fork, embed, or wrap the Codex runtime. Before you copy upstream code, verify its fit, isolate it, review its license, and record its provenance.
