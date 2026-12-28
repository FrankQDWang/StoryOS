# Domain docs

StoryOS uses a single domain context.

## Before exploring

- Read `GLOSSARY.md` at the repository root. It lists the glossary design areas and tells how to find a term in `docs/glossary/` with `grep`. Read only the area files that you need.
- Read the ADRs under `docs/adr/` that affect the area being explored.
- If either location does not exist, proceed silently. Domain files are created lazily when a term or architectural decision is actually resolved.

## Layout

```text
/
├── GLOSSARY.md
├── docs/
│   ├── adr/
│   └── glossary/
└── ...
```

`GLOSSARY.md` is the index of the glossary. `docs/glossary/` holds one file for each design area. The glossary is not a specification or implementation notebook. It defines canonical domain terms and explicitly rejected synonyms without implementation details.

In a definition, write another glossary term with its capital letters and without bold type.

`docs/adr/` contains only decisions that are hard to reverse, surprising without context, and the result of a real trade-off. Delete an ADR that does not meet these three conditions. Before the deletion, move each constraint of the ADR that no code, no test, and no other document gives into the document that owns its subject.

The code says what StoryOS does, and an ADR gives why. An ADR is a title and one short paragraph of one to three sentences: the context, the decision, and the reason. Add a Considered Options section only when the rejected options are worth keeping. Add a Consequences section only when it gives an effect that is not obvious. An ADR has at most 250 words, and the behaviour of the code, the rules of a surface, and the Limits of a pull request do not go into it.

Each ADR in `docs/adr/` is a current decision. A new ADR has no `status` field. When a decision changes, do these steps in one change:

- Write a new ADR for the new decision. Give the earlier decision and the reason for the change in its paragraph, or in a Considered Options section when that section adds information.
- Delete the earlier ADR. When the new ADR replaces only a part of the earlier ADR, delete only that part.
- Correct each link to the deleted ADR or part.

Git keeps the deleted text.

## Consumer rules

- Use the glossary's canonical vocabulary in issue titles, designs, APIs, test names, and implementation discussions.
- If a needed concept is absent, decide again whether a new term is necessary. If it is, resolve it through domain modeling. Then add it to the area file that owns its concept.
- If proposed work contradicts an existing ADR, identify the conflict explicitly instead of silently overriding the decision.
