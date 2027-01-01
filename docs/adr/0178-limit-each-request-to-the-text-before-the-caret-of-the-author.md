# Limit Each Request to the Text before the Caret of the Author

A continuation that reads later text can give away the plot. The Author decided that the page sends the caret with each request, and that the text before it is the limit of that request, also of a question ([#2779](https://github.com/FrankQDWang/StoryOS/issues/2779)).

- The Insertion Point is the caret that an act of the author gave, or else the end of the Current Chapter. A caret that the page put at the start of a Chapter does not count, because it would hide the Chapter.
- The Host resolves the Writing Scope by the manuscript order at each RunStep and stores it in the Operation Requirement. The point moves with the edits of the author.
- The caret selects no edit target ([ADR 0062](0062-make-the-exact-selection-references-of-a-message-the-working-target.md)). A Selection Reference can be after the point, and the text around it stays outside the scope.
- The words of the author start a Whole-Book Review, and the page has no control for it.

## Considered options

- The caret in each steering input. Rejected: one Run would have text from two boundaries.
- A comparison by Chapter number or Tool address. Rejected: a prologue and an epilogue have addresses with no order, and a move of a Chapter keeps its address.

## Consequences

- Two edits around the point in one paragraph between two RunSteps move the point back to the start of the change, and never forward.
