# Start a Branch as a New Conversation After a Completed Run

The author can continue the talk from a Run **X** that is not the newest Run, or that has a later answer that the author does not want to keep. ADR 0137 gives the tree of the Runs: each Run of the author has the Run before it, and that Run can be a Run of another Conversation. This ADR gives the first message of a branch (#2405). The first request of a branch sends the turns of its path ("The First Request").

## The Form

A branch is one more form of the Conversation selection of a message of createAgentRun: `{ "kind": "branch", "run_id": X }`. The Server makes a new Conversation whose first Run has X as its `predecessor_run_id`, in the one transaction of a new Conversation of today: the Conversation row, its own Memory settings revision, and the Run. The answer is the answer of a new Conversation, and the admission writes the Activity event `agent_run_created` as for each message.

A branch copies no row and changes no row of the Conversation of X. The Runs before the branch point stay in their Conversation, and each reader that walks the path goes through `predecessor_run_id` into it (ADR 0137). So X can be a Run that is not the newest of its Conversation, a version, or a Run of a branch, and a Run of the Conversation of X can work at the same time as the branch. A message in the Conversation of X after X does not see the branch: `next_conversation_run` reads only the Runs of its Conversation.

Before the first message, the Server stores nothing of a branch. The form of today keeps its digest: a new kind of the selection does not change the canonical form of the other kinds.

## The Refusals

X must be a completed Run of the author of the Project with a final answer. The adapter reads the fact that the named Run has no final answer, and Core gives it a refusal only for a branch, after the named Run outside (ADR 0138). The order of a branch is:

1. `assistance_unavailable` (422).
2. `run_not_in_conversation` (422): X is missing, of another Project, or not a Run of the author.
3. `run_not_completed` (422): X has no final answer. It is in work, refused, or cancelled, or it completed with no answer (`final_answer_rows`). So the first request of the branch cannot have its turn. No present code says this: `conversation_busy` names the Conversation of the request, and that Conversation is new.
4. `invalid_chapter_join` (422): the Chapter of the request is not the current Chapter, as for a new Conversation of today. The Chapter of X does not count: a Run reads the Chapter of its own request.
5. `conversation_busy` (422): only the order of `run_id`. X must have a `run_id` below the new Run, as the check of migration 0016 requires.
6. `skill_selection_unavailable` (422).

Only a branch reads the fact of step 3. A message in an existing Conversation after a named Run and a version keep their rule of ADR 0138: a version of a cancelled Run is admitted. A `run_id` that is not a UUID gets 400 `invalid_request`, as each identity of the form.

## The First Request

The start of a Run decides by its place, not by its Conversation, whether it has earlier turns. Only the first Run of a new Conversation after no named Run has no Run before it, so its start skips the read. Each other Run reads the earlier turns of the path that ends at the Run before it, by the rule and the limit of ADR 0102: the message, the steering inputs that a RunStep read, and the final answer of each completed Run. A turn of X above the limit of ADR 0102 is left out with the older turns. The admission does not read the size of a turn, so the branch is admitted. Its first request then has no section of earlier turns: no turn, and no line that older turns are left out, because the Host adds the section only when it has a message (`assemble_earlier_turns`).

The first request of a branch has no prior response, because the prior response of a request comes only from a Run of its own Conversation (ADR 0137). The second Run of the branch continues the response of the first by the rule of today.

The path of the first Run is the path that ends at X, so:

- When X is a version, the path has X and the Run before its turn, and not the other versions of the turn.
- When X is a Run of a branch, the path goes through each branch point into each Conversation.
- The path has only the Runs that the author continued from. One of them can be an earlier version of its turn, when the author continued from that version.

A version of the first Run of a branch has X before it (ADR 0138). It also has no prior response and the turns of the path to X. Its admission closes the open changes of the turn of that first Run (ADR 0139), and not a change of X.

## Memory Settings

A branch gets the Memory settings of a new Conversation of today, not the settings of the Conversation of X. The branch is a new Conversation with its own settings revision, and the settings of today are the same in each Conversation: no command and no surface changes them after their first write. The Memory work after an answer of the branch reads only the Runs of the branch, because the capture reads the path of the newest Run of its Conversation and keeps only the Runs of that Conversation.

## Retries

An exact retry of the command gets the stored answer of its key, with the same Conversation and the same Run, and it makes no second Conversation. The Server makes new identities at each request, so only the stored answer gives the identities of the first. When the answer is lost and the page sends the message again with a new idempotency key, the Server makes a second branch. That is correct: the second request is a new message of the author, and the page finds the first branch in the history list.

## Stored Facts

A branch adds no stored fact. It is a Conversation row, a Memory settings row, and a Run row whose `predecessor_run_id` is a Run of another Conversation. `delete_project()` deletes the Runs of a Project in one statement, so the foreign key to the Run before a Run holds, and the Project Export Archive has both columns of each Run (ADR 0137).
