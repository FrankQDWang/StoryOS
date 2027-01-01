# Keep Each Text for the Author at Its Place

A text that the author read could go or move: at 停止, at an error, and when a Steering Input made the first answer a Work Note. The author decided that no text that showed goes ([#2770](https://github.com/FrankQDWang/StoryOS/issues/2770)).

- A text with a Tool call after it in its response is progress: a Work Note, which folds at the end. A text with none is for the author. When it is not the final answer of a completed Run, it is a Kept Text and stays at its place.
- One Core rule selects it from the stored calls of the response: no call is stored, or the `finish` call would end the Run without 停止 or the Steering Input. It also applies to earlier Runs.
- The Run Timeline gives each Kept Text, and each suggestion names its call.
- The next request sends the Kept Text of 停止 or of an error as words of the assistant, and then a sentence of StoryOS that it is not complete.

## Considered options

- A stored row for each Kept Text. Rejected: the Model Attempt has the text.

## Consequences

- At 停止, the page keeps the characters that show. A reload can show about 1 s more.
- The request mapping changes, so an earlier package cannot continue a new Run.
