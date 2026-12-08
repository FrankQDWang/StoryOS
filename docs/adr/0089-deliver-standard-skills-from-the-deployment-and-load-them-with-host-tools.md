# Deliver Standard Skills from the Deployment and Load Them with Host Tools

The Skill glossary designed a StoryOS Skill Extension, uploads by the author, and script execution around the standard SkillPackage, but no real Skill of the author needs the Extension, and StoryOS has no sandbox. The operator of the deployment provides standard SkillPackages in one directory that only the Server reads at its start, `createAgentRun` gives the Project a content-addressed Snapshot of each package in the transaction that creates the Run, and the model loads a Skill or reads a file of it with the Host Tools `load_skill` and `read_skill_resource`, while the author can select a Skill for a message in the Skill picker. The provision by the operator is the consent to send the Skill text to the model destination, as the configuration of the operator is for the model and research destinations (ADR 0048, ADR 0090), and the Snapshot lets the Worker read only the database.

## Considered options

- An upload by the author, with a review of each candidate, a replacement, and a removal. Rejected by the author on 2026-11-12 for the first release: its tickets were more than half of Stage 6, and the author is the one person who adds a Skill today.
- Packages in the repository, compiled into the binaries. Rejected: a new Skill needs a release, each Skill changes the request fixtures of the tests, and a private or third-party Skill must enter the repository.
- The Worker reads the directory, or a Snapshot only at the first load. Rejected: two processes read the directory at two times, so a Run can pin a Skill that the Worker does not have.
- A script runtime. Rejected: it needs a server sandbox and a Tool Approval, and an approval prompt for each script is the interaction that the author refused in Stage 5.
- A typed load request that is not a ToolCall, or an approval for each load. Rejected: the tool loop of ADR 0091 already has the behavior, and the operator chooses the Skills while the Agent decides when a Skill helps.
- A stub for a long resource result after a compaction. Deferred by the author on 2026-11-15: a resource is small in each known package.

## Consequences

- The text of a Skill is instruction text of the operator, below the Host instructions and the Project Instruction and above Data-only Context, and a Skill gives no permission, no function, no disclosure right, and no authority.
- The author accepted one risk: the instructions of a third-party Skill can lead the Agent to put manuscript text into a research query. The controls are the choice of the Skills by the operator and the Host instructions, and in this release the author is the operator. In a later deployment with more than one author, the operator chooses the Skills for each author, and that release decides again what an author sees and controls.
- A Run that reads many long resources can end with `conversation_too_long`, because a compaction does not make a resource result smaller.
- A Skill that an author provides (an upload, a replacement, or a removal by the author) needs its own entry in a later release, and the author decides that design first.
- A later Stage that adds a script runtime builds the Tool Approval first, and a later Stage that adds a second Skill Installation Scope or a second Skill Source decides how packages with the same name coexist.
