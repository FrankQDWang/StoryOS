# Let the Model Read the Whole Manuscript and Choose Where It Writes

For a new text at an earlier place, the author wants no fact that only later text tells. The author decided on 2027-01-02 that the Host gives no read limit and no write position ([#2779](https://github.com/FrankQDWang/StoryOS/issues/2779)).

- A Run reads the whole manuscript, and it uses the Agent Memory, at each place of the work.
- The words of the author, the Selection References, and the Conversation give the place of a text. When they do not make it clear, the model asks.
- The caret is only for the typing of the author, and no request carries it.
- A constraint of this kind is an instruction to the model, as the Project Instruction is.

The model is able to follow such an instruction, and it needs the later text to keep the story consistent.

## Considered options

- Send the caret, and give a request only the text before it. Rejected after it was built: the author works at a caret that says nothing about the request, and the model lost the later text and the Agent Memory in each Chapter that is not the last one. Each read, each Tool, and each reference needed a second rule.

## Consequences

- No Host check proves that a draft tells nothing of the later text. The replay cases examine the drafts.
