---
status: accepted
---

# Give the Shown Data of Each Run in the Conversation Read, and Read Only the Newest Run at the Open of a Conversation

[The Open of an Earlier Conversation Sends One Run Read for Each Run of the Conversation](https://github.com/FrankQDWang/StoryOS/issues/2113) implements this ADR. It changes the item of [ADR 0094](0094-deliver-stage-7-with-one-project-instruction-and-agent-memory-as-typed-entries.md) section 10 on the Runs of the Conversation read. Each other item of that section stays.

## Context

Before this ADR, the panel opened an earlier Conversation with one Conversation read and then one Run read for each Run of the Conversation. The Conversation read gave only the identity, the author message, the Chapter, the status, and the Receipt time of each Run. Thus the panel needed the Run read for the result of each earlier exchange.

On the personal instance on 2026-12-07, the open of a Conversation with 41 Runs sent 41 Run reads, which gave 442 KB, and the open took 12.3 s. Each Run read also gave data that the panel does not show for an earlier exchange, for example the context of the Run.

## Decision

### 1. One read with only the shown data

The open of a Conversation is one read. The Conversation read (`storyos.query.project-conversation.response.v2`) gives, for each Run, the fields of before and the data that the panel shows:

| Field | Content |
| --- | --- |
| `steering_inputs` | The identity and the author message of each retained steering input. |
| `decision` | The decision, as the current Run read gives it. |
| `results` | Each result, as the current Run read gives it. |
| `skill_uses`, `manuscript_uses` | The Skills and the manuscript Tool uses of the Run. |
| `plan`, `subruns` | The plan and the Subruns, when the Run has them. |
| `unknown_create_successor` | The successor of an unknown create, as the current Run read gives it. |

The answer has no other data of a Run: no context, no Model Attempt, no stream item, no usage, no evidence, no Run Preview, no compaction, no reference recovery, and no original result retrieval.

### 2. The same reads as the Run read

The Host reads the shown data of each Run with the reads of the current Run read, so that the two answers are the same for a Run. All the reads go in one read-only transaction on one connection. The reads of all Runs go together in two groups, as the reads of one Run read do: the second group needs the answers of the first group. Thus the count of waits for the database does not grow with the count of Runs.

The Host reads the shown data only of the Runs that the answer gives. The row of one more Run sets only `completeness` `truncated`.

### 3. A failure

When one read of the data of one Run fails, the Conversation read fails with that error, and the answer has no part of the Conversation. The panel then does as for each failed open ([#1966](https://github.com/FrankQDWang/StoryOS/issues/1966), [#2046](https://github.com/FrankQDWang/StoryOS/issues/2046)).

### 4. The panel

The open sends the Conversation read, and then one Run read for the newest Run only. Each exchange shows from its row of the Conversation read when that read answers, also the result of a settled newest Run. The newest Run keeps its Run read for these reasons:

- The page takes each Run answer of the Run that it follows through one path ([ADR 0112](0112-wake-the-worker-and-the-server-with-a-database-notification-and-push-the-run-read-to-the-page.md) section 6).
- The controls, the Run Preview, and the Proposals of the current exchange use fields that the Conversation read does not give.
- The load of the page also reads the current Run.

The newest exchange has one render path. Before the Run read of the newest Run answers, the data of the exchange come from its row. After it, they come from the Run read. The panel keeps the same components for the exchange across the two answers, so a state of the author in them stays: for example, an open Subrun drawer stays open. Each shown part that the row has shows when the Conversation read answers, for a settled Run and for a Run that works: the result, the plan, the Subrun list, the Skill uses, the manuscript uses, the Research turn, the Proposal links, and the steering messages. A Run shows its Skill uses and its manuscript uses only after it settles, as before. Only the parts that need the Run read come with it: the Run Preview, the Proposal controls, the button "用到故事里", and the follow of the Run.

The record of the tab keeps the shown data of each earlier exchange, and not a full Run read.

### 5. What stays

The text of the panel, the limit of 64 Runs and the line of a truncated Conversation, the failure behaviour, the record of the tab, the follow of a newest Run that works, and the Run read (`getAgentRun`) stay.

## Considered options

- **One Run read for each Run, at the same time (before this ADR).** Rejected: the count of requests and the size of the answers grow with the Conversation.
- **One set-based query for all Runs.** Rejected: it is a second implementation of each read of the shown data, so the Conversation read and the Run read can give different data. The two groups give a fixed count of waits with the same reads.
- **No Run read also for the newest Run.** Rejected: the newest Run needs the fields of the Run read for its follow and its controls (section 4).

## Consequences

- The open of a Conversation reads the Runs with 2 requests, also for a long Conversation: the Conversation read and the Run read of the newest Run. The read of the research sources of the current exchange stays as before.
- The Conversation read is larger than before for each Run, and smaller than the Run reads that it replaces, because it has no context.
- A change of what the panel shows for an earlier exchange changes the Conversation read too.
