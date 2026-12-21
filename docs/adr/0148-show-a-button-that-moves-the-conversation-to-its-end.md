# Show a Button That Moves the Conversation to Its End

After the author moves the conversation up, the view no longer follows the end (ADR 0145), so the newest text grows below the view and nothing tells the author how to come back to it. The panel now shows the button 回到底部 of sample 13, frame 5, above the composer while the view does not follow the end and the end is 2 px or more below it; a click moves the view to the end with the spring of the follow, or at once with reduced motion, and the view follows again.

## Considered Options

- Show the button while the end is below the view. Rejected: the spring of the follow is a little behind a text that grows, so the button would show and go during each follow.
- Put the button in the composer. Rejected: the composer then changes its height, and sample 13 puts the button above it, in the middle.

## Consequences

- The button floats over the text of the conversation, so the scroll rule of the UI standards has this one exception.
- A steering input that goes to the place of the question at the top leaves the end below the view, so the button shows after it.
