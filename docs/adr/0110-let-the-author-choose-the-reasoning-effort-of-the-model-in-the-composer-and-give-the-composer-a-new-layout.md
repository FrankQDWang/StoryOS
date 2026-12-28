# Let the Author Choose the Reasoning Effort of the Model in the Composer, and Give the Composer a New Layout

The time of a model request is mostly its output, and a trial on 2026-12-01 showed that a lower effort made a rewrite and a continuation much faster. The author judged that the effort is not the cause of a poor text. So the author chooses the Reasoning Effort of a Run in the composer, from the values of the model itself. A Run with no choice and each background Run get the default `medium` of the Registration, and the Web Client keeps the last choice for each Project in the browser.

## Considered options

- StoryOS levels over the values of the model, for example "fast" and "deep". Rejected by the author: the effort shows as the model has it.
- A fixed lower effort for each Run. Rejected by the author: the user selects the model and the effort.
- The choice in the Project settings. Rejected: the author does not see it while writing.
- The default `high` of the model. The author selected `medium`.
