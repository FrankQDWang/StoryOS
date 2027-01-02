# Live check of the research sources (#2798, criterion 2)

One run of 3 Runs, 2027-01-02T13:55:18Z to 14:05:34Z, at the commit `7bcafe211043c95497ea217f75d9c5c23b722a3e` with the mapping `v43`. 19 model requests, 520,130 reported input tokens, 32,841 reported output tokens. Each Run completed, each attempt is comparable, the provider rejected no request, and no stop condition occurred. No attempt was replaced: the page opened each time and showed only its abstract.

| Attempt | Model requests | Reported input tokens | Reported output tokens |
| --- | --- | --- | --- |
| 1 | 5 | 112,074 | 8,555 |
| 2 | 7 | 197,426 | 16,311 |
| 3 | 7 | 210,630 | 7,975 |

**Result by the rule of the plan: 0 of 3. Criterion 2 is not met.** `judgments.md` has the quotes, the narrow reading (2 of 3), and the source of each claim. An executor (a Claude session) judged, and not the Author.

**Also seen**

1. **A test entry is the research result of the author (attempt 2).** The Host refused three calls of `submit_research` with 14 claims each, because a citation was not an id of a source. In calls 2 and 3 the model joined the first half of one id to the second half of another one. The refusal does not name the id. The fourth call recorded one claim, and its summary starts with "测试：". One Run records one result, so the 14 claims are only in the answer.
2. **A wrong id also occurred in attempt 1**, and the second call was correct. In attempt 3 the arguments of the first call were not a JSON object, and the second call was correct.
3. **The tag `tool_sources` had the kind and the date of each source** in each request: `page` or `search_result`, and a date or `no date`.
4. The Worker log has the warning `mcp input schema change` for `web_fetch_exa`: the Exa server now has another input schema. Each fetch gave its result.

**Not recorded:** the charge of the run and the number of requests that the Exa server received are unknown. The Runs made 5 `web_fetch` calls and 6 `web_search` calls.

**Files:** `plan.md`; `check.ts`, the script with the case; `run.log`; `requests.md`, the request log and the calls; `judgments.md`; one JSON file for each attempt, with the request payloads, the ToolCalls, the answer, and the logs. In each payload and each ToolCall, the text of a web result is replaced by its length and its SHA-256. The locations stay.
