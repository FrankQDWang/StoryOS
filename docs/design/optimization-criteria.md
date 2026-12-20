# Acceptance of StoryOS optimizations

The author writes a long novel on the [personal instance](../operations/hosted-personal-instance.md). Use these criteria for [Protect writing and recovery, reduce operating costs, and add Agent Trace to StoryOS](https://github.com/FrankQDWang/StoryOS/issues/2426). Use the [writing and recovery measurements](../research/writing-and-recovery-as-a-novel-grows.md) as the baseline.

## Priorities

1. Keep all functions, author control, Project Scope, access checks, privacy and data integrity. Preserve cancellation, retry, replay, Author Undo and recovery.
2. Protect writing, reliability and task quality. Reject repeated interruptions, missed stops and worse task results.
3. Compare CPU, peak memory, storage, traffic, time and maintenance together. Accept a reversible cost increase only when the measured benefit justifies it.

Under pressure, protect input, save and recovery first. Then protect direct author actions and Runs that the author started. Let background Memory work and indexing wait. Defer optional statistics and diagnostics first. Preserve accepted work, ownership checks, critical failure records and recovery evidence. Show what slowed. When capacity returns, show that work resumes automatically and each effect occurs once.

Keep the existing pools and notifications. Add no permanent connection. Release transactions before waiting for a reader. An operation that holds a connection must never need another connection from that pool.

## Evidence

| Area | What to compare | What can disprove the benefit |
| --- | --- | --- |
| Writing | Vary manuscript size, Conversation length and retained Runs separately. Test writing during a long response. Include recovery and export without AI. | A missed edit, a failed recovery or a delay that persists after load falls. |
| Operation | Separate host, application, database and network costs. Measure writes and database bytes separately from page traffic. | A smaller field saves no traffic on the measured path, or less work delays a real change. |
| Agent Trace | Find a Run from a symptom. Compare structured records with the short text. Check access again before each detail read. | A hidden ambiguity, a guessed fact, a private value in routine logs or polling after the reader leaves. |
| Agent results | Match safe tasks, starting data, settings and scoring. Check Proposal or Memory quality, first success, correction, time and usage. | A completed Run missed its goal, lost an instruction or introduced a new error. |
| Code and checks | Name the remaining owner of each rule and the check that detects each original fault. Compare local checks and GitHub separately with like caches. | A second owner remains, a fault passes or the time saved falls within the original variation. |

Use deterministic cases for exact changes and faults. For model behavior, repeat real requests under the [live model request procedure](../agents/delivery.md#live-model-requests). Plan automatic requests too. Keep counterexamples. A measurement gives no approval to change prompts, budgets or routes.

An Agent Trace reads the existing Operational Records. Identify missing evidence. Keep no second transcript. A diagnostic limit cannot remove source records or extend their [retention](../foundation/run-event-mailbox-snapshot-retention-and-archival-semantics.md). Preserve the diagnostic field allowlist. Each new production limit needs an approved versioned policy.

## Decision and reversal

Record the benefit, possible cost increase, strongest objection, evidence that would disprove the benefit and steps to reverse the change. Use exact counts for deterministic effects. For variable costs keep sample counts, spread, failures and cache conditions. Compare each batch with its start and the integrated result with the original baseline. Use comparable host loads. Withdraw or narrow regressions, including cumulative ones.

The coordinator chooses measurements and reversible changes. Decide by required behavior, evidence, total cost, simplicity and ease of reversal in that order. Record the decision. Votes and quotas do not decide. Stop when the effect is clear and the costs are acceptable, or when further trials show no useful gain. A repeatable negative result can complete a designated experiment. It cannot satisfy a required feature or count as a saving.

Report total gains, regressions, uncertainty and open decisions. Keep adjacent findings separate. Stop only the affected work. The author decides product defaults, permissions, disclosure, retention, contract limits, irreversible actions, new services or costs, deployment, waivers and the final merge into `main`. The [delivery rules](../agents/delivery.md) and [coding standards](../../CODING_STANDARDS.md) apply.
