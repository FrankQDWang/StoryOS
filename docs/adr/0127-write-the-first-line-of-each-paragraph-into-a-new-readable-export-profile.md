# Write the First Line of Each Paragraph Into a New Readable Export Profile

The exported text did not show the first line of a paragraph ([#2366](https://github.com/FrankQDWang/StoryOS/issues/2366), [ADR 0126](0126-store-the-first-line-of-a-paragraph-on-its-block-and-a-default-on-the-project.md)). A new export has the profile `storyos.readable-export.utf8-lf.v2`, with the layout of `storyos.readable-export.utf8-lf.v1`. In v2, an indented paragraph starts with two U+3000 characters, and a flush paragraph and a small heading start with none. A paragraph with no value of its own takes the default of the Project that the command transaction reads. An empty paragraph gets no characters.

## Considered options

- Change v1 in place. Rejected: a v1 Artifact and its golden file keep their bytes, and a profile names one set of bytes.
- Make the text of the first line in the Worker. Rejected: the pinned source is the manuscript at the admission. The admission makes the body of each Chapter from its Blocks, and the pinned source keeps `{title, body}`.
- Start an indented paragraph with ASCII spaces or a tab. Rejected: two U+3000 characters are the indent of Chinese prose, and they are what the editor shows.

## Consequences

- An export operation keeps the profile of its admission. The Worker writes that profile into the Artifact, so an export that was admitted with v1 and that ends after the upgrade gives a v1 Artifact with the body that was pinned.
- Migration 0015 lets the operation and the Artifact have v1 or v2.
- An export of a selection uses the same rule.
- The text that starts with a space or with U+3000 keeps it after the indent.
