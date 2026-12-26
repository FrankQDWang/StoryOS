# Delete Each Stored Record and Each Operation That No Code Uses

A count of 2026-12-26 found tables that no product code reads, two Queries that no client sends, and a form of the Proposal Withdrawal for the producer of a Proposal, which no Worker and no client sends. Each change of the store and of the Author Undo had to keep them. The author decided on 2026-12-26 to delete them, and a later need is a new ADR. This record replaces the decision to keep an Authority History Floor for each Project, the decision that Author Undo keeps a Withdrawal by the producer, and the part of [ADR 0098](0098-remove-the-three-proposal-recovery-commands-that-no-client-sends.md) that kept the three tables of the removed recovery commands.

## Decisions

- **Seven tables go**, with their rows: the outcome-unknown observations of an Author Command Admission, the reopenings of Operations, the replans, the reopenings of withdrawn Proposals, the generation heads, the authority history floors, and the tools of a Tool Registration. The first four never had a row of the product. The code only wrote the other three. The heads repeat the newest generation of a Proposal, the floors repeat the first Snapshot of a Project, and the tools are constants of the code.
- **A Project Export Archive has 75 tables, and not 81.** Six of the seven tables were in it. Nothing reads an archive back into StoryOS: there is no import, and the download checks only the entries that it stored. An export that captured its source before the upgrade still completes, with the 81 tables, because the build refuses a missing table and not an additional one.
- **`listResearchSources` and `getResearchSource` go.** The page shows the sources from the Research Artifact and from the Run read, and those records stay.
- **Only the author withdraws a Proposal.** The stored value `current_producer_withdrew` stays legal in the CHECK constraint, because a change of the constraint gives nothing.

## Considered options

- Keep the empty tables, because a table with no row costs nothing. Rejected: the Project delete, the archive, the catalog, and their tests name each table.
- Delete `embedding_attempts` also, because no code reads it. Rejected: it is the record of which text left StoryOS for a model destination.
- Delete `updateProjectAssistance` and the Project Export Archive also, because the page does not send them. Rejected: the recovery drill needs the archive, and the operation is the only maker of a state that the Run gates read.
