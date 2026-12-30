# Plan of the live run (#2641 and #2656)

- **Purpose:** examine with the real model the new version of an open suggestion with no Selection Reference (#2641), and
  the message after a stop (#2656).
- **Product:** the release package of the merged head of `claude/new-version-in-place-1d3dcf`: the packaged Server
  (`STORYOS_WORKER=0`) and one packaged Worker with `STORYOS_MODEL_DESTINATION=volcengine_agent_plan`, on one disposable
  database of `scripts/dev-postgres.sh`. The run does not touch the personal instance. The Worker reads its key itself.
  The scripts read no key and no env file.
- **Model:** the Registration `…fa39` with the mapping `storyos.volcengine-agent-plan.responses.create.v24`.
- **Sample:** one new Project with one Chapter of 6 paragraphs in Chinese (`cases.json`).
- **Requests of the author:** 8, in one Conversation, with no Selection Reference.

| Case | Message | Before it | Expected |
| --- | --- | --- | --- |
| C1 | 把这一章续写到八百字。 | no suggestion | the author stops it after 6 s; no suggestion |
| C2 | 太长了，只写两句就好。 | the stopped turn | the Chapter goes on with two sentences |
| C3 | 再改一版。 | the suggestion of C2 | a new version in its place |
| C4 | 把第二、三、四段各改一版，写得更紧张一点。 | the suggestion of C3 | three more suggestions; the suggestion of C3 stays |
| C5 | 第三段那条建议再改一版，其他的不动。 | four suggestions | a new version of paragraph 3; the others stay |
| C6 | 再改一版。 | four suggestions | a new version of paragraph 3; the others stay |
| C7 | 再改一版，短一点。 | the author adds 她没有伸手。 to the suggestion of paragraph 3 | a new version of paragraph 3; the request has the words of the author; the others stay |
| C8 | 第二段和第四段的建议也各再改一版。 | four suggestions | new versions of paragraphs 2 and 4; the others stay |

- **"5 of 5" of #2641:** C3, C5, C6, C7, and C8. Each gives a new version in its place, and no answer tells the author to
  accept or reject first.
- **Model requests:** 2 or 3 for each message, about 17 in all. The guard cap is 24 in all and 8 for one Run. A compaction,
  a `Retrieve`, a Subrun, a Memory request, a web request, or an embedding request is not expected; the guard refuses
  the last four.
- **Stop rule:** one run and no second run. The run stops at a refused Run, a refusal of the guard, a request above 60,000
  reported input tokens, `InvalidSubscription`, or a Run with no end in 5 minutes. A result that is not as expected is a
  finding.
- **Evidence:** the wire payloads, the Model Attempts, the ToolCalls, the Run reads, the guard log, and the Server and
  Worker logs, on the tag `evidence/new-version-in-place-2026-12-30`. No database dump and no Project Export Archive.
