# Show a Button That Moves the Conversation to Its End

After the author moves the conversation up, the newest text grows below the view, and nothing told the author how to come back to it. The panel now has one follow state, on only while the view is at its end or a move of the follow to the end runs: with it on, a change of the content moves the view to the end (with the spring of ADR 0145 while a text releases, else at once), and a change of a size that no change of the content gives keeps the view at the end; a move of the author up and a fold that the author opens turn it off and move no view; a move down to 24 px from the end or less, a new message, the button, and a change of a size or a fold that shows the end turn it on. The button 回到底部 of sample 13, frame 5 shows while the follow is off and the end is 2 px or more below the view, and a click, Enter, or Space moves the view to the end with the spring, or at once with reduced motion.

## Considered Options

- Show the button from the place of the end and of the move, with no follow state. Rejected: a fold that the author opened gave no scroll event, so the follow stayed on below the view, and the next change of the content moved the view away from the text that the author read (#2523).
- Take each change of the size of the content that no change of the content gives as a fold. Rejected: while a text releases, a frame of the text and a fold change the size in the same frame, so only the change of `hidden` tells a fold.
- Show the button while the end is below the view, also during a move. Rejected: the spring of the follow is a little behind a text that grows, so the button would show and go during each follow.

## Consequences

- The button is in the composer dock, as in the sample, and floats over the text of the conversation, so the scroll rule of the UI standards has this one exception.
- A fold is a change of `hidden` in the conversation in the frame of a click of the author on its control: the steps of a group, the sources of a step, the memory. A change of `hidden` with no click is a change of the content: the groups of a Run join at its end, and the joined group shows open when the author opened one of them. A late font and a scroll bar change a size with no fold, so with the follow on the view stays at the end.
- A wheel up stops the follow before its scroll, so that a move to the end does not take the place back. A wheel that moves no view (an inner element takes it, or it moves less than a pixel) gives no scroll, so two frames later the follow is on only at the end.
- A steering input that goes to the place of the question at the top leaves the end below the view, so the button shows after it.
