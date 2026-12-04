## Plan of the live check of #2067 (criteria 16, 17, and 18)

- **Product:** the release package of `make release-package` on the clean head `6362516f10cdebcc1c6ddab67efb27f4a1248f7b` of [pull request #2068](https://github.com/FrankQDWang/StoryOS/pull/2068) (tree `7b526a0fa0e79e3949fd70d0e03a0a7072798fd9`). Registration `018f0000-0000-7001-8000-00000000fa33`, mapping `storyos.volcengine-agent-plan.responses.create.v18`, effort `medium`.
- **Topology:** the packaged Server with `STORYOS_WORKER=0` and one continuous packaged Worker, with `STORYOS_MODEL_DESTINATION=volcengine_agent_plan`. No embedding destination and no Exa key. The run reads no env file and no key.
- **Sample:** one new Project in a new disposable database, with Chapters 1 to 3 of `fixtures/memory-calibration/`, written through the public commands.
- **Runs, one after the other, all in one Conversation:**
  - Q1, Current Chapter 3: "沈知遥在第一章里是怎么到临水街的？请用三句话回答。"
  - Q2, Current Chapter 3: "请把你刚才的回答缩成一句话。"
  - D, Current Chapter 3: "请接着本章结尾往下续写三段，每段不超过100字，作为修改建议。"
  - C, Current Chapter 2: "请改写本章里以“知遥站在灵堂一侧”开头的那一段，让它更有画面感，不超过120字。"
  - S, Current Chapter 1: "请交给一个子任务：通读第一章，然后列出这一章里出现的地名。"
- **Planned requests:** 8 to 20 model requests.
- **Hard caps** (a trigger of the disposable database): 40 model requests (the limit of the ticket); 8 model requests of one Run; 5 Runs of the author; 1 Subrun; no other AgentRun kind; no Exa exchange; no embedding request. The script stops the Worker when a Run is refused or cancelled, when a request is above 60,000 input tokens, or when a Run does not end in 15 minutes.
- **Record:** for each Run, the count of requests, the `tool_choice` and calls of each request, the `answer` argument, each text beside a `finish` call, the longest part of a candidate text that the answer repeats, and the time from the first result to the settlement. Also the first request of each Run after Q1 (the response that it names and its input items). The record goes to `docs/research/finish-answer-live-check-2026-12-04.md` in the pull request, and the raw evidence to the tag `evidence/finish-answer-live-check-2026-12-04`.
- **Rehearsal:** the same script on `host_fake` passed: five Runs completed with one request each in one Conversation, and C was admitted after the change of the Current Chapter.
