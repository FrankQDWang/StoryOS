## Plan of the live run (#2406)

- **Purpose:** prove with the real model the three request situations of #2401: a second continuation of one prior response (重新生成 of a second turn), a message after an older version, and the first message of a branch (ADR 0137, ADR 0138, ADR 0140). Also a replaced answer with a change (ADR 0139).
- **Product:** the release package of `ui-standards-3` at `c7ac8f8ab900bbd95ee0e8ea2d7e8966d59f0433`, with no change. The packaged Server (`STORYOS_WORKER=0`) and one continuous packaged Worker with `STORYOS_MODEL_DESTINATION=volcengine_agent_plan`, on one disposable database of `scripts/dev-postgres.sh`. The Worker reads its key itself; the scripts read no key and no env file. The mapping and the Model Registration are the ones of that package; the report gives them from each Model Attempt.
- **Sample:** one new Project with assistance on, one Volume, and one Chapter with 3 paragraphs, written through the public commands. No Memory entry.
- **Steps:** each step is one public HTTP command. The script waits for the end of each Run (`getAgentRun` about each 0.3 s) before the next step.

| Step | Command (HTTP interface) | Marked fact and expected result |
| --- | --- | --- |
| A1 | createAgentRun `{kind: new}`, message: 记住：灯塔守护人名叫「乌桕」，他养的猫叫「铜铃」。只回答「记住了」。 | completed. The turn has the marked words 乌桕 and 铜铃. |
| A2 | createAgentRun `{kind: existing, conversation_id: A}`, message: 给乌桕的猫编一个 8 位编号，大写字母和数字随机混合。只回答：「<猫的名字>的编号是<编号>」。 | completed. The answer has 铜铃 (knowledge of A1) and an 8-character code **K2**: the marked fact of the old answer. |
| A2v | createAgentRun `{kind: version, conversation_id: A, run_id: A2}` (重新生成 of A2) | admitted, `closed_proposal_ids` empty, completed. The first request continues the response of A1, which A2 continued already. The answer has 铜铃 and a code **K2v**, and it does not have K2. |
| B | createAgentRun `{kind: existing, conversation_id: A, after_run_id: A2}`, message: 刚才那个编号是多少？只回答编号。 | completed. The answer has K2 and does not have K2v. |
| C1 | createAgentRun `{kind: branch, run_id: A1}`, message: 乌桕的猫叫什么？我们之前给它编过号吗？编过就写出编号，没有就说没有。 | admitted with a new Conversation C, completed. The answer has 铜铃 and has neither K2 nor K2v. |
| C2 | createAgentRun `{kind: existing, conversation_id: C}`, message: 把你上一条回答里猫的名字倒过来写，只回答这两个字。 | completed. The answer has 铃铜. |
| D1 | createAgentRun `{kind: new}`, Working Target the current Chapter, message: 用 propose_edit 把第一段改写得更简短，只改第一段，然后结束。 | completed with one open Proposal **P1** for paragraph 1. |
| D1v | createAgentRun `{kind: version, conversation_id: D, run_id: D1}` (重新生成 of D1) | admitted with `closed_proposal_ids` = [P1]; completed with one open Proposal **P2** for paragraph 1. |
| Accept | acceptProposal of P2 (its revision, its Validation Receipt, its Operation, the head of the Chapter) | receipt `applied`; paragraph 1 of the Chapter is the candidate text of P2. getProposal of P1 gives the closure `superseded`. |

- **Evidence of each request:** from the stored wire payload of each Model Attempt (`payload.wire.serialized_payload`): `previous_response_id`, and whether the input has the section of the earlier turns (`[turn N]` with `Author:` and `Assistant:`), and its turns. From the Model Attempt: the `response_reference`. Expected for the first request of each Run:
  - A2 and A2v: `previous_response_id` = the response of A1, and no section of earlier turns. So the route gets the same prior response a second time at A2v.
  - B: `previous_response_id` = the response of A2 (the old version), not of A2v.
  - C1: no `previous_response_id`; the section of earlier turns has `[turn 1]` only, with the message of A1 and the final answer of A1 from the Host records.
  - C2: `previous_response_id` = the response of C1.
  - D1v: `previous_response_id` absent (first Run of D), the same request as D1.
  Each later request of a Run continues the response of the request before it in that Run.
- **Repeats:** only one. When K2v is the same as K2, one more 重新生成 of A2 (A2v2), and B then must not have K2v2. When it is the same again, stop. No other repeat.
- **Planned requests:** about 1 request for each Run of A1, A2, A2v, B, C1, C2, and about 2 for each of D1 and D1v: about 10, at most 16 with the corrections of the Host. No automatic request is expected. Each request has less than 20,000 reported input tokens (a request with a prior reference has the full conversation as its input).
- **Hard caps** (triggers of the request guard on the disposable database, as in the guard of #2369): 30 model requests in all, 8 of one Run, 9 Runs of the author, no Subrun, no other AgentRun kind, no Exa exchange, no embedding request, no due time of background Memory work.
- **Stop rule:** stop at once and report to the coordinator, with no further request, when:
  - the route refuses a request with a prior response (the second continuation of the response of A1 at A2v, or any other);
  - HTTP 400 `InvalidSubscription`;
  - a Run is refused or cancelled, or has no end in 10 minutes;
  - a request has more than 60,000 reported input tokens, or the guard refuses a request;
  - a result is not the expected result of its step (for example K2 in the answer of A2v or C1, no K2 in B, no Proposal of D1 or D1v, a `closed_proposal_ids` other than [P1], an Accept that is not applied).
- **Evidence:** the tag `evidence/regenerate-branch-live-2026-12-19` with this plan, the scripts and the guard, the wire payload of each request, the Model Attempts, the ToolCalls, the Runs, the Proposals and their Revisions, the answers of each command, the guard log, and the Server and Worker logs. The script exports the store evidence after the last step (the Accept). No database dump and no Project Export Archive. Each file is examined for a key, an e-mail address, and a home path before the push. The report `docs/research/regenerate-branch-live-2026-12-19.md` names the tag.
- **Reads added at the approval** (no model request; a failed check of a read is noted, not a stop): `getProjectConversation` of A after A2v (the newest path and the versions of the second turn), of A with `through_run_id` = A2 after B, and of C after C2 (`branched_from`, the rows A1, C1, C2); the history list after C2 (the `branched_from` of C). Before D1v, getProposal of P1 (`open` with a pending Operation; a stop when not). After the Accept, getAgentRun of D1 is the same as before D1v. The proof of each case is the stored wire payload; the answer text is the second sign.
