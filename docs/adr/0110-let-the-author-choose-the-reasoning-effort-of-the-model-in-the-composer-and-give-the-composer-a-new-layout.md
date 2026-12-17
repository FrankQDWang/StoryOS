# Let the Author Choose the Reasoning Effort of the Model in the Composer, and Give the Composer a New Layout

The time of a model request is mostly the output of the model, StoryOS sent no reasoning field so the route used the default `high` of the model, and a live trial on 2026-12-01 showed that a lower effort made a rewrite and a continuation much faster. The author judged that the effort is not the cause of a poor text, so the author chooses the Reasoning Effort of a Run in the composer from the values of the model itself, a Run of the author with no choice and each background Run get the default `medium` of the Registration, and the Web client keeps the last choice for each Project in the browser. Because the route does not enforce `tool_choice: "required"`, the Host adds one sentence to a later decision request of the same Run that continues from a complete response with text and no Tool item, so that the request is not empty (ADR 0091).

## Considered options

- StoryOS levels over the values of the model, for example "fast" and "deep". Rejected by the author: the effort of the model shows as the model has it.
- A fixed lower effort for each Run with no choice. Rejected by the author: the user selects the model and the effort.
- The choice in the Project settings page. Not selected: the author does not see it while writing.
- The default `high` of the model, and no change of the background Runs. The author selected `medium` for both.
- A second text with no `finish` call as the final answer. Not selected: a text must not end the Run by accident, which is the reason of the author for the `finish` rule (ADR 0091).

## Consequences

- The new head Registration `fa31` replaced `fa30`, and `fa32` replaced the fake Registration `fa18`, in the same change, an exception to ADR 0097. A kept `fa30` would serve only a Run that continues between the installation and the first admission on `fa31`, and after the removal such a Run refuses before its dispatch. Thus the installation does the check of ADR 0097 before the upgrade: a read shows that no Run that can continue (queued, paused, or working) exists on the instance.
- [UI standards](../design/ui-standards.md) ("Menu" and "Composer") replace the layout of the composer and of its menu that this decision gave. The decision about the Reasoning Effort stays.
