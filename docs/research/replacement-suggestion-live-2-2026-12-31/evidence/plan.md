# Plan of the second live run (#2744)

- **State:** done on 2026-12-31. The author approved at most three rounds. Round 1 ran on `f8817202cbcfd5db0ae58aa38a77877293911750` and did not pass. The words of the instructions changed. Rounds 2 and 3 ran on `ba8f7f8a45286cd620f24799c7a414bebee13d88` and passed. The bar was two passes in a row.
- **Script:** after round 1, `live.ts` also saves the text that the model writes beside its calls (`texts_beside_the_calls` in `notes.json`).
- **Purpose:** measure the words of the Tool `propose_replacement` that changed after the first run (the report `docs/research/replacement-suggestion-live-2026-12-31.md`): the card for a title of which only some places change, no pair for a word that describes the thing, and no answer that repeats the summary.
- **Product:** the release package of the head that the coordinator names, with no change. The packaged Server (`STORYOS_WORKER=0`) and one packaged Worker with `STORYOS_MODEL_DESTINATION=volcengine_agent_plan`. The Worker reads its key itself. The scripts read no key and no env file.
- **One round:** one start of `run.sh` on a new disposable database: the seven Chapters of the tracked fixture, then its four requests, each in a new Conversation, and then the Web case. The coordinator names the number of rounds with the answer of the author.

| Request | Known answers: 换 / 不换 / 拿不准 |
| --- | --- |
| `name_without_doubt` | 17 / 0 / 0 |
| `short_name_that_is_a_thing` | 45 / 6 / 3 |
| `title_of_two_persons` | 7 / 7 / 1 |
| `thing_with_unrelated_names` | 17 / 2 / 0 |

- **Record of each request:** the facts of the first run, the text of the answer (`answer`), and each pair of the card that is not in the known answers (`pairs_not_known`). `notes.json` has each note of each call.
- **Web case**, with no model request: the card of `short_name_that_is_a_thing`, its drawer, 替换, and 撤销. The script compares each Chapter after the press with the places of the card, without the paragraphs that the Receipt names as kept. `web-texts-after-replace.json` and `web-texts-after-undo.json` have the text of each Chapter.
- **Passed, for each round:** each of the four requests ends with a card and 0 wrong changes, and the Web case is true for the changes and for 撤销. The answer, the pairs, the places that are not sure, the places that stay by mistake, the time, the tokens, and the notes are facts for the record.
- **Planned model requests:** 3 to 6 for each Run, 12 to 24 in one round. The first run had 17 for the four requests.
- **Hard caps of one round:** 40 model requests in all, 20 of one Run, 4 Runs of the author, no Subrun, no other AgentRun kind, no Exa exchange, no embedding request, no background Memory work.
- **Stop:** the guard refuses a request, a request has more than 60,000 reported input tokens, a Run has no end in 10 minutes, a request of the author is not admitted, or the route gives `InvalidSubscription`. A wrong change or a Run with no card is a result, and it is no stop.
- **Evidence:** a new tag `evidence/replacement-suggestion-2-<date>` with this plan, the scripts, the guard, and the files of each round. `scan.sh` examines each file before the push.
