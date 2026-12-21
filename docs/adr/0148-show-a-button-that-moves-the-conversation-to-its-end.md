# Show a Button That Moves the Conversation to Its End

After the author moves the conversation up, the view no longer follows the end (ADR 0145), so the newest text grows below the view and nothing tells the author how to come back to it. The panel now shows the button 回到底部 of sample 13, frame 5, while the end is 2 px or more below the view and no move of the follow to the end runs; a click moves the view to the end with the spring of the follow, or at once with reduced motion, and the view follows again. The panel reads this rule at each event that can change it: a scroll, a change of the content, a change of the size of the view or of a part of its content, and the start and the end of a move.

## Considered Options

- Show the button while the view does not follow the end. Rejected: a change of a size moves no view and gives no scroll event, so a taller window left a button with nothing below, and a shorter window or a composer that grows put the end below the view with no button.
- Show the button while the end is below the view, also during a move. Rejected: the spring of the follow is a little behind a text that grows, so the button would show and go during each follow.

## Consequences

- The button is in the composer dock, as in the sample, and floats over the text of the conversation, so the scroll rule of the UI standards has this one exception.
- With the follow on, a change of a size that moves no view, as a window that gets shorter does, shows the button. The next change of the content moves the view to the end.
- A steering input that goes to the place of the question at the top leaves the end below the view, so the button shows after it.
