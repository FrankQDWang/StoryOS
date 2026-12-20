# Acceptance of StoryOS optimizations

The author writes a long novel on the [personal instance](../operations/hosted-personal-instance.md). Use these criteria for [Protect writing and recovery, reduce operating costs, and add Agent Trace to StoryOS](https://github.com/FrankQDWang/StoryOS/issues/2426). Start each comparison with the [writing and recovery measurements](../research/writing-and-recovery-as-a-novel-grows.md).

## Order of decisions

1. Keep the functions, author control, Project Scope, access checks, privacy and data integrity. Preserve cancellation, retry, replay, Author Undo and recovery. A saving cannot compensate for a failure here.
2. Protect uninterrupted writing, reliable operation and the result of the task. Reject a change that repeatedly interrupts writing, misses a stop or gives worse results.
3. Compare CPU, peak memory, storage, traffic, elapsed time and maintenance together. Accept an increase only when the measured benefit justifies it and the change is reversible. For similar results prefer the simpler change that is easier to reverse.

Under pressure, protect input, save and recovery first. Then keep direct author actions and Runs that the author started responsive. Let background Memory work and indexing wait. Defer optional statistics and diagnostics first. Keep accepted work, ownership checks, critical failure records and recovery evidence. Show what slowed. When capacity returns, show that normal work resumes without a manual reset and each effect occurs once.

Use the existing pools and notifications. Add no permanent database connection. Release a transaction before a wait for a reader. A checkout must not need a second checkout from the same pool to finish.

## Evidence of a benefit

| Area | What to compare | What can disprove the benefit |
| --- | --- | --- |
| Writing | Vary manuscript size, Conversation length and retained Runs separately. Compare input, save, Chapter changes and stop during a long answer. Include recovery and export without AI. | A missed edit, a failed recovery, a late stop or a delay that persists after load falls. |
| Operation | Separate host, application, database and network costs. Measure writes and returned database bytes separately from page traffic. | A smaller field saves no traffic on the measured path, or less work delays a real change. |
| Agent Trace | Find an AgentRun from the symptom. Compare the structured records and the short text. Inspect a selected item only after a fresh access check. | A hidden ambiguity, a guessed fact, a missed failure, a private value in routine logs or polling after the reader leaves. |
| Agent results | Match safe tasks, starting data, settings and scoring. Check the intended Proposal or Memory facts, meaning, first success, correction, time and usage. | A completed Run missed its goal, an instruction was lost or the correction made a new error. |
| Code and checks | Identify the remaining owner of a rule and the remaining detector for each original fault. Compare local checks and GitHub separately with like caches. | A second owner remains, a fault passes or the time saved falls within the original variation. |

Use deterministic cases for exact changes and faults. For questions of model behavior, use repeated real requests under the [live model request procedure](../agents/delivery.md#live-model-requests). Plan automatic requests too. Preserve counterexamples. Do not change a prompt, budget or route as a result of a measurement.

An Agent Trace reads the existing Operational Records. Keep information that is missing or no longer available explicit. No second transcript is necessary. A diagnostic limit cannot remove source records or extend their [retention](../foundation/run-event-mailbox-snapshot-retention-and-archival-semantics.md). Preserve the diagnostic field allowlist. A new production limit needs an approved versioned policy.

## Decision and reversal

For each change record the intended benefit, a cost that can increase, the strongest objection, the observation that would refute the benefit and the steps to reverse it. Compare exact counts for deterministic effects. For variable costs keep sample counts, spread, failures and cache conditions. Compare each batch with its start and the integrated result with the original baseline. Withdraw or narrow a regression, including a cumulative one. A repeatable negative result can complete a designated experiment with the original behavior in place. It cannot satisfy a required feature or count as a saving.

The coordinator selects measurements and reversible technical changes and records each decision. Use required behavior, evidence, total cost, simplicity and ease of reversal in that order. Votes and quotas do not decide. Stop when the effect is clear and the remaining costs are acceptable, or when further work has no evidence of useful gain. Report total gains, regressions, uncertainty and open decisions.

Keep adjacent findings separate. Stop only the affected work for a decision. The author retains product defaults, permissions, disclosure, retention, contract limits, irreversible actions, new services or costs, deployment, waivers and the final merge into `main`. The [delivery rules](../agents/delivery.md) and [coding standards](../../CODING_STANDARDS.md) apply.
