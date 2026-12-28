# Deliver Standard Skills from the Deployment and Load Them with Host Tools

The operator of the deployment provides standard SkillPackages in one directory that only the Server reads at its start. `createAgentRun` gives the Project a Snapshot of each package, and the model loads a Skill with the Host Tools `load_skill` and `read_skill_resource`, or the author selects one for a message. This provision is the consent to send the text of the Skill to the model destination. The Worker then reads only the database, so no Run pins a Skill that it does not have.

## Considered options

- An upload by the author. Rejected by the author on 2026-11-12 for the first release: it was more than half of Stage 6, and the author is the one person who adds a Skill.
- Packages in the binaries. Rejected: each new Skill needs a release.
- A script runtime. Deferred: it needs a sandbox and a Tool Approval.

## Consequences

- The text of a Skill is instruction text below the Host instructions and the Project Instruction. It gives no permission, no disclosure right, and no authority.
- The author accepted one risk: a third-party Skill can lead the Agent to put manuscript text into a research query.
- Deferred: a stub for a long resource result (author, 2026-11-15), the StoryOS Skill Extension, a second source or scope of Skills with its rule for equal names, and a Skill that an author provides, whose design the author decides first.
