# Let a Closed Group That Did Not Apply End the Retired Journal Prefix

Under ADR 0036 a closed group without a collection left the working set only with the next collected group, so 2,400 candidate records with no Chapter edit stopped the input ([#2233](https://github.com/FrankQDWang/StoryOS/issues/2233)). Now the retired prefix can also end at a closed group that has no collection and did not apply. The working boundary then names that retained group with `closed_group`, and the group row is its proof, so no payload is removed.

## Considered options

- A payload collection for candidate records. It deletes local candidate text that only the Proposal Revision of the Server keeps. It also does not close the work of a deleted Chapter, because that group has no successor.

## Consequences

- An applied group without a collection still leaves only with a collected group after it, because the base that it installs comes from that collection.
- A group stays while a later record that no group covers follows it, because that record binds what the group gives.
- A version before this ADR reads a closed boundary as a corrupt Journal.
