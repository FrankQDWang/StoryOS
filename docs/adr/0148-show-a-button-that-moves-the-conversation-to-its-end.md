# Show a Button That Moves the Conversation to Its End

After the author moves the conversation up, the view no longer follows the end (ADR 0145), so the newest text grows below the view and nothing tells the author how to come back to it. The panel now shows the button 回到底部 of sample 13, frame 5, while the follow is off and the end is 2 px or more below the view; a click moves the view to the end with the spring of the follow, or at once with reduced motion, and the view follows again. One state says whether the view follows, and the button reads it: the follow is on only while the view is at its end or a move of the follow to the end runs (#2523). With the follow on, a change of the size of the view moves the view to the end at once, and a change of the size of the content with no change of the content (a fold that opens) that puts the end below turns the follow off. A change of the size that shows the end turns the follow on. The time and the symbols of the answer actions are no change of the content.

## Considered Options

- Show the button from the place of the end and of the move, with no follow state. Rejected: a fold that the author opened gave no scroll event, so the follow stayed on below the view, and the next change of the content (a paced frame, the time of the answer actions) moved the view away from the text that the author read (#2523).
- Show the button while the end is below the view, also during a move. Rejected: the spring of the follow is a little behind a text that grows, so the button would show and go during each follow.

## Consequences

- The button is in the composer dock, as in the sample, and floats over the text of the conversation, so the scroll rule of the UI standards has this one exception.
- With the follow on, a window that gets shorter and a composer that grows keep the view at the end, and no button shows. A taller window that shows the end turns the follow on.
- A steering input that goes to the place of the question at the top leaves the end below the view, so the button shows after it.
