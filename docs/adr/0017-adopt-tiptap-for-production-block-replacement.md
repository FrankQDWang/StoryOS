# Adopt Tiptap and ProseMirror for One Production Block Replacement

The production manuscript surface replaces the textarea write path with Tiptap and the ProseMirror packages of `@tiptap/pm`, behind an adapter that StoryOS owns. Tiptap is never Authoritative State: the adapter captures only a complete supported edit as a Block intent, and only Core settles an edit that Admission admitted. The adapter allocates a candidate identity for each new Block and does not let UniqueID mint or repair an identity at hydration, because Core validates and owns the Manuscript Block identity; StarterKit was rejected, because the supported write shape is paragraph and heading Blocks, not lists, marks, or editor History.

## Consequences

- A major upgrade of Tiptap or ProseMirror is a new adoption review. It pins the package graph again and runs the production replacement journey again.
