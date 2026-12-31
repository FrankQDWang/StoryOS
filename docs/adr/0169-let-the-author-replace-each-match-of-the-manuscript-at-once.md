# Let the Author Replace Each Match of the Manuscript at Once

A change of more than one place was a Proposal, also when the author asked for it. To change the name of a character in a complete book, the author then accepts one change at a time. On 2026-12-31 the author decided 全部替换 ([#2653](https://github.com/FrankQDWang/StoryOS/issues/2653)): one press changes each exact match, with no question before it.

It stays a Direct Author Action. The change is deterministic, the search shows the new words at each match before the press, and one ⌘Z takes all of it back. Each other change of many places stays a Proposal.

The command writes one Author Action and one Receipt, with one Authoritative Commit and one Revision for each changed Chapter. A Receipt had at most one commit before. The settlement profile `AuthoritativeRevisions` writes them.

## Considered options

- One Author Edit for each Chapter. Rejected: one ⌘Z then takes back only one Chapter, and a fault in the middle leaves a part of the book.
- One commit with many Revisions. Rejected: the history, the export, and the undo read one Revision from each commit.
- A Proposal for each match. Rejected: the author decided the change already.

## Consequences

- A paragraph with an open candidate does not change ([ADR 0125](0125-refuse-each-input-in-a-paragraph-with-an-open-candidate.md)).
- The Undo applies to all Chapters or to none.
