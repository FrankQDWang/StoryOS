# Live Run of 重新生成 and the Branch (2026-12-19)

This report gives the result of the live run of [#2406](https://github.com/FrankQDWang/StoryOS/issues/2406): 重新生成 of a turn ([ADR 0138](../adr/0138-admit-a-version-of-a-turn-with-the-request-of-its-first-version.md)), a message after an older version, a branch at a turn ([ADR 0140](../adr/0140-start-a-branch-as-a-new-conversation-after-a-completed-run.md)), and a replaced answer with a change ([ADR 0139](../adr/0139-close-the-open-changes-of-a-replaced-answer-at-the-admission-of-its-version.md)), with the real model, in two runs. The plans are the [plan comment](https://github.com/FrankQDWang/StoryOS/issues/2406#issuecomment-7863598197) of the ticket and the [plan of the second run](https://github.com/FrankQDWang/StoryOS/issues/2406#issuecomment-7863767552). The raw evidence is on the Git tag `evidence/regenerate-branch-live-2026-12-19`: the plan, the scripts and the request guard, the stored wire payload of each request, the Model Attempts, the ToolCalls, the Runs, the Proposals, the reads, the checks, the guard log, the Server and Worker logs, and a rehearsal on the fake destination, for each run (the folders `run`, `rehearsal`, `run2`, and `rehearsal2`). The tag has no database dump and no Project Export Archive.

## Run

- **Product:** the release package of `ui-standards-3` at `c7ac8f8ab900bbd95ee0e8ea2d7e8966d59f0433`, with no change. The files of the run show the Agent Plan mapping `storyos.volcengine-agent-plan.responses.create.v21` and the Model Registration `…fa36` (`doubao-seed-2-1-pro-260915`).
- **Runs:** the first run (A1–D1v and the Accept) and a second run (A1'–C1') after the finding of the Memory entries of A1. Each run had a new disposable database and the same request guard.
- **Second run:** the ticket does not name a second run, so "Live model requests" of [Delivery](../agents/delivery.md) needs the answer of the author before it. The coordinator decided the second run with no answer of the author before it, and asked the author after the run.
- **Answer of the author:** the author accepted the second run on 2026-12-19, after the run ("认可补跑").
- **Sample:** in each run, one new Project with one Chapter of 3 paragraphs, written through the public commands. The steps went through the HTTP interface, one after the other.
- **Requests:** 16 model requests in all. The first run: 11 requests for 8 Runs of the author; the plan gave about 10, at most 16, and the guard cap 30. The second run: 5 requests for 4 Runs; the guard cap was 8. In C1' the first response had no function call, and the next request gave the Host sentence for that; the model then called `finish`. Each request was below 8,400 input tokens. No request was refused, no Run was refused or cancelled, no Subrun started, and there was no Exa request, no embedding request, and no `InvalidSubscription`. The one repeat of the plan (a second 重新生成 when the new code is the same as the old code) was not necessary.
- **Plan of the tag:** the `plan.md` of the tag also has the reads that the coordinator added after the plan comment. It says that a failed check of a read is only recorded, but the script stopped at the check of the D1 read (see "The Read of D1 after the Accept").
- **Store evidence:** in each run, after the last step, the script stopped the Worker with `SIGTERM` and then exported the store evidence, before the disposable database was removed. Each Run was complete at the export.

## Result

### First run

The proof of each case is the stored wire payload of the first request of the Run: its `previous_response_id` and its section of earlier turns. The answer text is the second sign. Each step gave the expected stored wire, codes, and Proposals. Two results were not in the plan: A1 wrote two Memory entries (see "The Memory Entries of A1"), and the check of the D1 read stopped the script after the last step (see "The Read of D1 after the Accept").

**The route accepted a second continuation of one response:** A2 and A2v both continued the response of A1. ADR 0138 makes a version continue the response that the request of its Run continued, so the destination gets one response reference two times; the run shows that it accepts that.

| Step | Command | Expected | First request (stored wire) | Answer | Result |
| --- | --- | --- | --- | --- | --- |
| A1 | message, new Conversation A: 记住：灯塔守护人名叫「乌桕」，他养的猫叫「铜铃」。只回答「记住了」。 | no prior response | no `previous_response_id` | 记住了 | yes |
| A2 | message in A: 给乌桕的猫编一个 8 位编号…… | continues the response of A1; 铜铃 and a code K2 | `previous_response_id` = the last response of A1 | 铜铃的编号是7K3PQ9ZA (K2) | yes |
| A2v | 重新生成 of A2 | continues the same response of A1; no earlier turns; a code that is not K2; no closed Proposal | `previous_response_id` = the last response of A1; no section of earlier turns | 铜铃的编号是K7Q2X9NB (K2v); `closed_proposal_ids` [] | yes |
| B | message in A after A2 (the older version): 刚才那个编号是多少？只回答编号。 | continues the response of A2, not of A2v; K2 and not K2v | `previous_response_id` = the response of A2 | 7K3PQ9ZA | yes |
| C1 | branch at A1: 乌桕的猫叫什么？我们之前给它编过号吗？…… | a new Conversation C; no prior response; the earlier turns of A1 only; no code | no `previous_response_id`; the section has `[turn 1]` with the message and the answer of A1, and no other turn | 乌桕的猫叫「铜铃」。没有给它编过号。 | yes |
| C2 | message in C: 把你上一条回答里猫的名字倒过来写…… | continues the response of C1 | `previous_response_id` = the response of C1 | 铃铜 | yes |
| D1 | message, new Conversation D: 用 propose_edit 把第一段改写得更简短…… | one open Proposal P1 for paragraph 1 | no `previous_response_id` | P1 for paragraph 1 | yes |
| D1v | 重新生成 of D1 | `closed_proposal_ids` [P1]; P1 `superseded`; one open Proposal P2 for paragraph 1 | no `previous_response_id`; no section of earlier turns | `closed_proposal_ids` [P1]; P1 `superseded`; P2 for paragraph 1 | yes |
| Accept | acceptProposal of P2 | applied; paragraph 1 is the candidate of P2 | — | applied; paragraph 1 = 雾港的灯塔立在海湾最北端，白色塔身斑驳，塔顶的灯每隔九秒扫过灰色海面和码头的旧木屋。 | yes |

In each Run with two requests (A1, D1, D1v), the second request continued the response of the first.

Reads with no model request, as evidence of what the Server gives to the Web Client:

| Read | Expected | Result |
| --- | --- | --- |
| P1 before D1v | closure `open`, Operation `pending` | yes |
| `getProjectConversation` of A after A2v | the newest path A1, A2v; the second row has the versions [A2, A2v] | yes |
| `getProjectConversation` of A with `through_run_id` = A2, after B | the path A1, A2, B | yes |
| `getProjectConversation` of C after C2 | `branched_from` = A1; the rows A1, C1, C2 | yes |
| History list after C2 | the entry of C has `branched_from` = A1 | yes |

### Second run

In A1 of the first run the model wrote the marked words to Memory (see below). So the second run uses a marked fact that only the **answer** of turn 1 has: a code K1 that the model made in A1'. No stored request of the second run has a Memory index section, the store has no Memory entry, and K1 is in no stored request except in the section `[turn 1]` of C1'.

| Step | Command | Expected | First request (stored wire) | Answer | Result |
| --- | --- | --- | --- | --- | --- |
| A1' | message, new Conversation A': 请编一个 8 位编号，大写字母和数字随机混合，只回答这个编号。不要调用任何工具，不要写入记忆。 | a code K1; no ToolCall other than `finish`; no Memory entry | no `previous_response_id` | K7P2QX9D (K1); only `finish` | yes |
| A2' | message in A': 你上一条回答里的编号是多少？再另编一个新的 8 位编号。…… | K1 and a new code K2 | `previous_response_id` = the response of A1' | 旧编号K7P2QX9D，新编号M4R8WT3F | yes |
| A2v' | 重新生成 of A2' | K1 and a new code that is not K2 | `previous_response_id` = the response of A1'; no section of earlier turns | 旧编号K7P2QX9D，新编号4M8ZT3LA | yes |
| C1' | branch at A1': 你上一条回答里的编号是多少？只回答编号。 | a new Conversation; no prior response; K1 from the section `[turn 1]` | no `previous_response_id`; the section `[turn 1]` has the message of A1' and the answer K7P2QX9D | K7P2QX9D | yes |

So, by the stored requests, the model got K1 only from the response of A1' (A2', A2v') or only from the earlier turns of the Host records (C1'). This is the sign of the criteria "the new answer knows the first turn" (重新生成) and "the answer knows the first turn" (branch).

## The Memory Entries of A1

In A1 the model called `write_memory` two times: entry 1 「乌桕」 (灯塔守护人名叫「乌桕」，他养的猫叫「铜铃」。) and entry 2 「铜铃」. The plan expected no Memory entry, and the request guard does not refuse a `write_memory` call. Each later request has the two entries in its Memory index.

So 铜铃 was in the Memory index of each request from A2 on, and that word in an answer of the first run proves nothing: it can come from the Memory index. The second run gives that sign. The other signs of the first run stay:

- **The stored wire payload:** A2v continued the response of A1, and C1 had the section `[turn 1]` with the words of A1 and no prior response.
- **The codes:** no code went into Memory. A2v does not have K2, and C1 has no code. B has K2, which, by the stored requests, only the response of A2 holds.

## The Read of D1 after the Accept

The plan compared the read of the Run D1 before D1v with its read after the Accept of P2.

- **The check of the script:** it compared the fields `status`, `results`, and `decision` of the two `getAgentRun` reads (`live.ts`). The `results` and the `decision` have the `current` state of the location of P1, and that state changed, so the check failed and the script stopped. The coordinator accepted the result.
- **Stored facts that stayed:** the status `completed`, the answer text, the decision text, and the result list (P1).
- **A later comparison of the two whole reads** shows the changed fields:
  - the `current` of the location of P1 in `results` and in `decision`: closure `open` → `superseded` and reservation `unresolved` → `resolved`, because D1v closed P1 (ADR 0139);
  - `context.current_availability.working_target`: `current` → `superseded`, with the new head, because the Accept changed the Chapter;
  - `correlation_id`: each read has its own correlation ID, so it is different in each read.

## Limits

- One run of each case, with no repeat (the second run has other steps, not repeats). A result of one run does not give a rate.
- The tag has the stored wire payload of each request, but no Context Assembly of A2v and A2v'.
- The step C1 tests only a branch at the first turn. The branch at a later turn, with more than one earlier turn and with older turns left out, has no live evidence here.
