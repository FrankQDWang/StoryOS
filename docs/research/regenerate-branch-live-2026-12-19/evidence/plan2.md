## Plan of the second run

The first run is valid for the wire proof, for K2 / K2v, for B, and for the D steps. In A1 of the first run the model wrote 铜铃 to Memory, so that word was in the Memory index of each later request and proves nothing there. This second run uses a marked fact that only the **answer** of turn 1 has: a code K1 that the model makes in A1'.

Same release package (`c7ac8f8a`), a new disposable database, a new Project and Chapter, the same request guard with the caps: 8 model requests in all, 8 for each Run, 4 Runs of the author, no Subrun, no Exa, no embedding, no Memory work.

| Step | Command | Expected | Evidence (stored wire of the first request) |
| --- | --- | --- | --- |
| A1' | message, new Conversation A': 请编一个 8 位编号，大写字母和数字随机混合，只回答这个编号。不要调用任何工具，不要写入记忆。 | completed; code K1 in the answer; no ToolCall other than `finish`; no Memory entry | no `previous_response_id` |
| A2' | message in A': 你上一条回答里的编号是多少？再另编一个新的 8 位编号。只回答：「旧编号<旧编号>，新编号<新编号>」。 | K1 and a new code K2 | `previous_response_id` = the response of A1' |
| A2v' | 重新生成 of A2' | K1 and a new code that is not K2 | `previous_response_id` = the response of A1'; no section of earlier turns |
| C1' | branch at A1': 你上一条回答里的编号是多少？只回答编号。 | K1 | no `previous_response_id`; the section `[turn 1]` has K1 in the answer of the assistant |

Additional evidence: no request has a Memory index section, and no request has K1 outside the `[turn 1]` section of C1'.

Stop rule: as in the first plan (a refusal of a second continuation, HTTP 400 `InvalidSubscription`, a guard refusal, or a result that this plan does not have). If a Memory entry exists after A1', stop after A1' with no further request; then the wire is the proof and the report says so. No third run, and no repeat.

The evidence goes to the same tag `evidence/regenerate-branch-live-2026-12-19`, in the folder `run2`, and to the same report.
