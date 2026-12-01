## Plan of the thinking effort trial

- **Purpose:** measure the time and show the text of the same four requests of the author at three values of the reasoning effort of the model. The author approved the trial on 2026-12-01 in conversation ("做对比试验"), with one new request field on a local trial branch that is never merged. The author compares the texts with no level names.
- **Why:** 466 recorded requests of 2026-11-14 to 2026-11-23 show that the time of a request is 4.3 s plus 19.9 s for each 1,000 output tokens, and that the arguments of a Tool call are at most 14% of the output tokens. StoryOS sends no `thinking` field and no `reasoning` field. The page "深度思考" of the route documentation (read on 2026-12-01) gives the default effort `high` for `doubao-seed-2-1-pro-260915`.
- **Product:** the branch `claude/thinking-effort-trial` from `main` `f60e5fb037bfe8265c35fd7ffe1f6bd7413ca63d`. Two changes, each with the mark `TRIAL-7c1e`: the request of a Run of the author gets `reasoning.effort` from the process variable `STORYOS_TRIAL_REASONING_EFFORT` of the Worker, and the adapter writes the reported usage to the log. The release package of `make release-package` on the clean trial commit: the packaged Server with `STORYOS_WORKER=0`, and one continuous packaged Worker. Each process has `STORYOS_MODEL_DESTINATION=volcengine_agent_plan` and `STORYOS_SKILLS_DIR=target/release-package/skill-packages`. No embedding destination and no Exa key. The run reads no env file and no key.
- **Levels:** `default` (no field, the behaviour of `main`), `low`, and `minimal` (no thinking). Each level has a new disposable database, so no Run reads a result of another level.
- **Fixed inputs of each level:** one new Project with Chapters 1 to 3 of `fixtures/memory-calibration/`, written through the public commands.
- **AgentRuns of each level:** 4 Runs of the author, each in a new Conversation, in this order:
  - A, Current Chapter 3, a question that needs Chapter 1: "沈知遥在第一章里是怎么到临水街的？请用三句话回答。"
  - B, Current Chapter 1, an exact small change: "把本章第一段里的“雨正下得紧”改成“雨下得正紧”，别的不要动。"
  - C, Current Chapter 2, a rewrite of one paragraph: "请改写本章里以“知遥站在灵堂一侧”开头的那一段，让它更有画面感，不超过120字。"
  - D, Current Chapter 3, a continuation: "请接着本章结尾往下续写三段，每段不超过100字，作为修改建议。"
- **Planned requests:** 12 Runs. The recorded Runs have 2 to 4 requests each, so the plan is 36 to 48 model requests. The first request of the level `low` is also the probe that shows if the route accepts the field.
- **Expected reported input:** 10,000 to 30,000 tokens for each request, at most 1,200,000 in all.
- **Hard caps:** a database trigger of each disposable database refuses the 13th model request of one Run, the 46th model request, the 5th Run of the author, the 3rd Subrun, each AgentRun of another kind, each Exa exchange, and each embedding request. The run script stops the Worker when a Run is refused or cancelled, when a request is above 60,000 input tokens, or when a Run does not end in 15 minutes.
- **Rehearsal:** one level on `host_fake` before the first live request.
- **Record:** the Server log, the Worker log, the wire payloads, the ToolCalls, the results of each Run, and the measures. Raw evidence goes on the tag `evidence/thinking-effort-trial-2026-12-01`.
