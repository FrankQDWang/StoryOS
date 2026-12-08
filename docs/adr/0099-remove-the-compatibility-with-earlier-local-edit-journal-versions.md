# Remove the Compatibility With Earlier Local Edit Journal Versions

The Web kept the upgrade of a version 3 or version 4 Local Edit Journal to version 5, a read-only reader of a version 4 Journal, and readers of records of removed paths, although no production deployment existed and no author data was in such a Journal. The Web aborts an upgrade from version 3 or version 4, a Journal that does not open puts the editor into read-only local recovery with `local_journal_unavailable`, and no reader converts or sends a shape of a removed path. The earlier Journal stays in the browser with each row, because it can hold author text that the Server does not have, so deleting it and creating a new one was rejected.

## Considered options

- Keep the upgrade and the read-only reader. Rejected: no Journal of an earlier version exists, and the paths cost about 1,300 lines of code and tests.

## Consequences

- After the first release that has author data, a change of the Journal version must have an upgrade path from each released earlier version, and a test of that path. [#1947](https://github.com/FrankQDWang/StoryOS/issues/1947) added the upgrade from version 5 to version 6 by this rule.
- The editor does not remove a stored Replan entry at load. The entry stays in the metadata store, no reader reads it, and no request sends it.
