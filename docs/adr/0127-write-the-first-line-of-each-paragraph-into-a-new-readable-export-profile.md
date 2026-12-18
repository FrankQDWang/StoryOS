# Write the First Line of Each Paragraph Into a New Readable Export Profile

The exported text did not show the first line that the editor shows ([ADR 0126](0126-store-the-first-line-of-a-paragraph-on-its-block-and-a-default-on-the-project.md)), so a new export has the profile `storyos.readable-export.utf8-lf.v2`, which writes two U+3000 characters for the indent of a paragraph. A new profile and not a change of v1, because a profile names one set of bytes: each v1 Artifact, and each export that was admitted with v1, keeps the bytes of v1 and the name v1.

## Considered options

- Make the text of the first line in the Worker. Rejected: the pinned source is the manuscript at the admission, so the admission makes the body of each Chapter from its Blocks and the default that it reads.
- Write ASCII spaces or a tab for the indent. Rejected: two U+3000 characters are the indent of Chinese prose in a plain text file.
