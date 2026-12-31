# Take the Work Note From the Text That the Model Writes Beside Its Calls

While a Run works, the author sees what the assistant does and not why. An argument `note` of each Tool gave the reason (the deleted ADR 0144). But in four live rounds, 43 of the 56 responses with a call other than `finish` also had the news as a text beside the call. StoryOS dropped that text, also when `note` was null, so the author missed the news. The author decided to use the way of ChatGPT ([#2752](https://github.com/FrankQDWang/StoryOS/issues/2752)): the text beside the calls is the Work Note, and no Tool has the argument.

The first call of the response decides. With `finish`, the text is no Work Note, because the argument `answer` is the answer ([ADR 0111](0111-end-a-run-at-the-response-with-the-finish-call-and-take-the-final-answer-from-its-argument.md)). A Subrun and a background Run have no Work Note, because no author reads their work while it runs.

## Considered options

- The argument `note` together with the text. Rejected: the model writes the news two times.
- A Host Tool for a sentence to the author. Rejected: it is one more call and often one more RunStep.
- The reasoning summary of the model. Rejected: it is long and not written for the author.

## Consequences

- A text that ends the Run shows as a Work Note until its response is complete, and then as the answer.
- A text of progress with no call ends the Run. Only the instructions prevent it.
