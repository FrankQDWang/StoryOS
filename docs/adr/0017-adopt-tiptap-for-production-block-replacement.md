# Adopt Tiptap and ProseMirror for One Production Block Replacement

The production manuscript surface replaces the textarea write path with Tiptap and the ProseMirror packages of `@tiptap/pm`, behind an adapter that StoryOS owns, and Tiptap is never Authoritative State: each author edit that the writing controller accepts becomes one complete Block intent that settles through the Local Edit Journal, Admission, Core, and PostgreSQL. The adapter allocates each new Block identity and stops UniqueID from minting or repairing an identity at hydration, because Core owns the Manuscript Block identity, and StarterKit was rejected, because the supported write shape is paragraph and heading Blocks, not lists, marks, or editor History.

## Consequences

- A major upgrade of Tiptap or ProseMirror is a new adoption review. It pins the package graph again and runs the production replacement journey again.
