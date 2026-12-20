## Plan for the matched Chapter capture trial

The purpose is to test what the Host records after a refused observation and whether explicit subjects improve the result. A past `observation_invalid` with a non-null entry motivates the test. I will not assume a live failure.

### Source and fixed conditions

Use integration commit `840848ed2d116e8dc3a06f2c63a3e0397340aaad`. Its only change from the package source `f38d353e8d089c39da4c425affe6e283c68c1bb6` is the report of #2444. Use that verified package and the local Agent Plan route. Each decision uses Registration `018f0000-0000-7001-8000-00000000fa36`, `doubao-seed-2-1-pro-260915`, mapping `storyos.volcengine-agent-plan.responses.create.v21` and medium effort. No profile, prompt, privacy, budget or validation change.

Each trial has a new disposable database, Project and Chapter. A short author Run asks only for a ready signal on an empty Chapter. Its completion permits scheduled Chapter capture. Then seed one synthetic author relationship at entry 1. Two people share the name Zhong Jia. The paper cutter is Yu Yun's older sister. The clockmaker has no family relationship to Yu Yun. Write the fictional passage with an Author Edit. Advance only the Chapter due time. Stop after capture, before consolidation. Keep the same starting Memory in all trials. A gives the passage with indirect wording. B restates the same facts with explicit subjects or relationships. Both passages of each pair have the same character count.

### Expected records and scoring

- N, same name. Expect two distinct relationships. The paper cutter studies under Fan Mo and the clockmaker studies under Gan Miao. One combined relationship record can cover both if the two assignments are explicit.
- R, existing relationship. Expect one new relationship. The paper cutter teaches Xi Ya. The existing sister relationship is context. A separate repeat of that relationship is a duplicate.
- C, conflict. Expect one conflict with author entry 1. The Chapter now makes the paper cutter the younger sister. The reason must identify the reversal. Do not replace the original with a new fact.
- E, no new fact. Expect `no_observation` and no accepted rows. An empty list from a failed capture or `step_limit` does not pass.

Score the stored observations of the capture by meaning, with the IDs of its Run and capture. Count correct targets, missing targets, unsupported additions, duplicates and a wrong record type separately. A complete result needs the expected facts in the expected form and no unwanted observation. Keep relevant context within a new fact. Score a correction only when the next request received the refusal and a later call settled. Report a refusal without a later opportunity separately. Compare elapsed capture Worker time, reported input and output of all capture requests, spread within each group and contrary pairs. Report setup requests separately. Log time, request ID, response reference when available and result.

### Count and stops

For each of the four cases use three matched A/B pairs. The order is N1 AB, R1 BA, C1 AB, E1 BA, E2 AB, C2 BA, R2 AB, N2 BA, R3 BA, N3 AB, E3 BA, C3 AB. This gives 24 independent trials. Expect one setup request and one or two capture requests per trial, or 48 to 72 in all. Allow at most two setup requests and nine capture requests per trial, including all automatic steps, reads, corrections and recovery Retrieve requests. The product limit of eight capture steps stays in force. The guard caps all 24 trials at 48 setup and 216 capture requests, or 264 in total. No other Runs, Subruns, Exa or embedding requests. There is no token budget.

Use the host fake for the forced non-null entry, a correction with only that field changed, eight repeated refusals, a valid conflict and a correct empty list. These checks send no live request. Record a live Tool refusal, an incorrect observation or a capture at the step limit as a task result. Stop and report a provider or process anomaly, a guard refusal, unexpected time or cost, a change of route or settings, or an unplanned request. Each Worker invocation has a four-minute time limit. No extra trial. Keep the raw wire bodies, ToolCalls, accepted observations and logs only on a dedicated evidence tag after a check of each file. Use no private content, database dump or Project Export Archive.
