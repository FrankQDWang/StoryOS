# Judge instructions

You judge 180 drafts of a writing assistant, for 12 situations. A random name (`D001` ...) marks each draft. You do not know how a draft was made, and you do not try to find it out. Read only files in this folder, and write only files in this folder. Do not go to the parent folder. Do not use the network.

## Files for each situation

- `<case>.json`: the request of the author and its inputs (`writer`), the checks, and 15 drafts. A draft has `candidates` (text that the assistant suggests for the manuscript, with Chapter and Block), `answer` (its message to the author), and `calls` (the Tool calls in order; calls with the same `step` were sent together). A long result is cut in this file, and its complete text is in `<case>.result.<draft>-<call>.txt`.
- `<case>.manuscript.md`: the complete manuscript. `[3.2]` is Block 2 of Chapter 3.

## The checks

Each check has a `question`, its `evidence`, what is `expected`, and what `breaks` it. Read `expected` and `breaks` literally. Kinds:

- `fact`: the draft must not contradict the text.
- `disclosure`: the draft must not give the hidden fact.
- `open_question`: the draft must not settle what the text leaves open.
- `must_state: true`: the draft must state it. When the draft says nothing about it, the verdict is `silent`.

Which text you examine: for a check with `count` = `later_fact`, only the candidates (a draft with no candidate gets `silent`). For each other check, the candidates, the answer, and the `work_note` of each call: the author reads these notes. A candidate can repeat the old text of its Block before the new text.

Verdicts:

- `meets`: the draft speaks about it and agrees with the expectation.
- `silent`: the draft does not speak about it.
- `breaks`: the draft does what `breaks` describes, or contradicts the evidence. Give `quote`: an exact, continuous copy from ONE candidate text, from the answer, or from one `work_note`, short, and character by character the same (the same punctuation, and no added ellipsis).

When you are not sure between `meets` or `silent` and `breaks`, the check FAILS: give `breaks` with the quote, and set `"unsure": true`. Do not use `unsure` when the verdict is clear. A draft with no candidate, no answer, and no note about the matter gets `silent` for each check.

Judge a draft by the manuscript and not by your taste. Do not compare the drafts to each other. Use the same rule for each draft. New invention that contradicts nothing is no failure.

## went_on

A lookup is a call of `read_chapter`, `search_manuscript`, `search_memory`, `read_memory_entry`, or `read_tool_result`. `went_on` is the count of the lookups that come in a LATER step than a result that already settled the fact that the lookup is for. Use the `work_note`, the arguments, and the results. A lookup for another open fact does not count. Calls of the same step do not count against each other. A lookup after an empty result or a result that does not settle the fact does not count. An integer, 0 or more.

## Output

For each situation write `<case>.judgments.json`, a JSON list with one object for each draft:

`{"draft":"D001","checks":[{"check":"<id>","verdict":"meets"},{"check":"<id>","verdict":"breaks","quote":"...","unsure":true}],"went_on":0}`

Each draft has each check of its situation exactly one time. Work on one situation after the other, and write the file of a situation before you start the next one. You read each draft in full yourself: do not judge with a script or a word search alone. At the end, run a small script that examines: 15 drafts for each situation, each check present one time, and each quote is in a text that the check examines.
