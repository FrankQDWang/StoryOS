# Delivery

This document gives the rules to deliver a specification and its tickets. The `Makefile` gives the check tiers ([ADR 0070](../adr/0070-verify-locally-with-one-check-command-and-keep-github-checks-cheap.md), [ADR 0162](../adr/0162-run-the-tests-of-the-changed-area-for-a-pull-request.md)). The [Issue tracker](issue-tracker.md) gives the `gh` conventions, ticket publication, the Wayfinder map, and the command that starts a workflow skill in each client.

## Roles

- **Author:** decides each change of the product, a contract, a number, a waiver, and each merge of an aggregate pull request into `main`. The author approves a ticket above 1500 counted lines only when the lines above the limit are mechanical or generated.
- **Coordinator:** one session for each specification. It owns the specification, the shared tracker state, and the integration branch. It starts the executor of each chain, answers the questions of the executors, runs the [cross review](#cross-review) of each pull request, examines the evidence, and merges the ticket pull requests and the aggregate pull request. Before dispatch, it splits each ticket above 1500 counted lines that the author did not approve. It approves a split only for its size.
- **Executor:** one session for an ordered chain of tickets, in one worktree. The executor implements each ticket, runs its checks, and sends its final report. It runs no review and does not merge.
- **Reviewer:** one of the three read-only reviewers of the cross review. Each reviewer is a new context.

## Standing approvals

The author approved these items for all work. Do them without a question:

- Start the chains of each ready ticket of an approved ticket graph. The approval of the graph also releases its execution, unless the author says otherwise.
- After the merge of a ticket, remove its merged branches. After the last ticket of a chain merges, archive the executor session and remove its worktree.
- Remove a heavy-run slot when the session of its owner file ended.
- Do a fix that a triage decision of the author approved.
- Send a live model request ([Live model requests](#live-model-requests)).

## Branches and pull requests

- The coordinator makes one integration branch for each specification from an exact `main` commit. During the specification, the coordinator can freeze `main`.
- Each ticket branch starts from the current tip of the integration branch. Two chains never change the same files at the same time.
- The ticket pull request goes into the integration branch. Its body starts with `Closes #<ticket>. Parent: #<specification>.`, so that the coordinator and the reviewers find the ticket.
- The aggregate pull request goes from the integration branch to `main`. Its body has a `Closes #<issue>` line for the specification and for each delivered ticket. It has no closing reference for an unmet product stage gate or for another specification.
- Implementation commits go to `main` only through the aggregate pull request. Each merge is an ordinary merge commit, unless the specification requires another method.

## Ticket life cycle

### 1. Specify and split

When Wayfinder has resolved the required decisions, use the `to-spec` skill, then the `to-tickets` skill. The parent owns the complete acceptance contract.

The author owns each product default. Before the approval of the ticket graph, the coordinator shows the author each product behaviour that the specification decides and the author did not, as one set of choices in product words with a recommendation each. The specification body records each answer, and the coordinator publishes only when each choice has an answer. For each new state or position of an AgentRun, the parent has one acceptance line for each author action (an edit of the Chapter or of a candidate, a steering input, a cancel, a pause), or the reason why that action cannot occur in that state. For an invariant that more than one entry can break, the parent lists the entries, and one ticket owns the proof of each entry.

Show the tracer-bullet breakdown, the test seams, and the real blocking edges to the author for approval. Publish the approved tickets as native children with native blocking edges and the `ready-for-agent` label. Each ticket fits one implementation context and the [change size](../../CODING_STANDARDS.md#change-size) rule.

A ticket body has Parent, What to build, and observable acceptance criteria. The native blocking edges are the only record of its blockers, and the body does not list them. Name stable Requirement IDs, authoritative inputs, and interfaces when the parent delegates them. Use an expand-contract sequence only when a wide refactor cannot stay a complete passing vertical slice. A criterion names a status, a problem code, or a state value only from the code that gives it. When it names an earlier Run or pass, it names the outcomes that count.

When a specification changes a request form of a real route, the live run is a ticket after the first slice that sends that form. Do not make it the last ticket, because its findings give more tickets.

### 2. Dispatch

The coordinator uses the `implement-spec` skill for the whole specification. A ticket is ready when each blocker ticket merged into the integration branch, that merge commit is an ancestor of the integration tip, and the dependent contract permits integration delivery. A product release gate, an external acceptance, and an explicit `main`-only gate still require their specified final evidence. Keep the native edge until the aggregate pull request merges. Unknown or failed evidence blocks the dispatch.

Before the release, the coordinator puts the ready tickets into chains. At most three chains run at the same time. A chain has the tickets that depend on each other or change the same files, in dependency order. When the author releases the execution, the coordinator starts each chain session in that turn. Each chain session starts with a new context, not a copy of the coordinator conversation. The brief names the ordered tickets, the integration tip, the files to read, and the items of earlier tickets. The coordinator adds a later ticket to the end of a running chain with one message. Only a ticket that no chain can take gets a new chain, within that limit. When a ticket stops on a question or a failure, the coordinator can move the later tickets of its chain to another chain with one message.

The ticket body is the only owner of its acceptance contract. Before the brief, the coordinator puts each decision that changes the scope or a criterion in the ticket body, and the brief only links to it.

### 3. Read, then claim

The executor reads the current ticket, the current parent, the native dependencies, `AGENTS.md`, [CODING_STANDARDS.md](../../CODING_STANDARDS.md), and the contracts and ADRs that the ticket names. Then it claims the ticket at once, with no plan for approval and no wait for a reply.

To claim, assign the issue and post the [Claim](#claim). When the coordinator changes the parent or the ticket, it tells the executor. The executor reads the changed body and posts a new Claim before it continues.

Before the first change, the executor compares each sentence of the ticket about the present code with the code. When it finds a difference, it sends it to the coordinator and waits for the answer. The coordinator puts each correction and each decision in the ticket body first, then sends the message. The executor reads the ticket body again before it opens the pull request and before the final report.

Ask the coordinator only for a real decision. A product, contract, number, or waiver question goes to the author through the coordinator. After a question, the executor pushes no part that the question is about and sends no review line before the answer.

### 4. Implement

- Use the `tdd` skill at the approved public seams.
- Commit on the ticket branch.
- Wait for `make check` and `make check-full` in the turn that starts the command, in steps of at most 2 minutes.
- When the counted lines will exceed the [change size](../../CODING_STANDARDS.md#change-size) limit, stop and report to the coordinator, which splits the ticket.

### 5. Open the pull request

When `make check-fast` and the tests that the ticket adds or changes pass, push the branch and open the pull request into the integration branch. Use the `pr` skill for the body.

### 6. Review

Before the review line, complete each evidence record that an acceptance criterion requires, except the Check Evidence Line of the tier. For a criterion that says "each", name one test case for each member. A fake obeys the [fake rules](../../CODING_STANDARDS.md#tests). The pull request body has the runtime component table of [Complexity](../../CODING_STANDARDS.md#complexity), or the line `Runtime components: none`.

When the work of the ticket is complete, `make check-fast` and the tests of the ticket pass, and the pull request is open, send the coordinator the review line `#<ticket> READY FOR REVIEW: PR <number> head <full SHA>`, and end the turn. The coordinator runs one [cross review](#cross-review) on that head and sends its findings comment.

Fix each finding whose decision is "fix". When the executor thinks that such a decision is wrong, it sends the line and the reason to the coordinator and waits. The coordinator decides, and it changes the ticket body first when the decision changes the contract. Handle each Sourcery review thread: fix the finding, or reply with the reason. Then resolve the thread.

Then merge the current integration tip into the branch, run `make check` one time on that head, and put its Check Evidence Line in the body. There is no second review.

### 7. Final report

Give one report to the coordinator with these items:

- The pull request link.
- The head commit and its tree.
- The Check Evidence Line of the head, and the result of the GitHub `verify` check.
- The link of the findings comment of the coordinator and, for each finding whose decision is "fix", its fix commit.
- The state of the worktree: clean or dirty.

Write the hand-over notes for later tickets and a retro. After the report, change the ticket only on a new request of the coordinator, and reply to a message with the facts only. After the merge, the coordinator sends the new integration tip in one message. Then start the next ticket at step 3, on a branch from that tip.

### 8. Merge the ticket

The coordinator examines the evidence against the [merge gate](#merge-gate), merges the ticket pull request, and posts the [Resolution](#resolution) on the ticket.

After each 10 merged tickets and after the last one, the coordinator runs one cross review on the new changes of the integration branch. Each finding that the coordinator decides to fix gets a fix issue.

### 9. Merge the specification

After the last ticket merges, the coordinator opens the aggregate pull request and puts a Check Evidence Line of its head or its tree in the body. Then it merges by the [merge gate](#merge-gate).

Then the coordinator synchronizes `main`. A closed issue alone does not prove acceptance, so the coordinator evaluates each parent user story on the `main` tree and posts the Resolution on the parent. It closes each issue that passed and is still open. It reopens each failed issue that GitHub closed. Then it refreshes the current map.

### 10. Retrospect and clean up

Use the `retro` skill before the work context is cleared. Record each environment finding that you can act on in its owner issue or contract. Remove the worktrees and the temporary branches only after their work and evidence are kept. Keep unrelated work and historical evidence.

A closed ticket and a historical record keep the workflow of their own commit.

## Check Evidence Line

The three tiers of the `Makefile`:

| Command | When |
|---|---|
| `make check-fast` | After each edit, with the Web source guards. The GitHub `verify` check runs it. |
| `make check` | On the head of each pull request. It also runs the tests of the changed area. |
| `make check-full` | One time before an install on the personal instance, and when a ticket requires it. It runs each test. |

Each tier prints one line at the end:

```text
Check Evidence Line: tier=check commit=<40-character SHA> tree=<tree SHA> result=PASS time=<UTC time> duration=<seconds>s area=crates:2,focused:30,changed:4,named:1 base=<SHA> second-run=<test file>
```

- `area` counts what the change since `base` selected: the crates, the focused Web test files, the changed ones, the named ones, and the tool tests. `web:NO-TEST` is a Web product change that no test in the run reaches. `area=whole` is a change that the rule cannot place: each test ran.
- A flow test opens the whole page or needs the packaged Server. It runs only when its file changed or when you name it. The executor names the flow tests of its area, `make check TESTS="test/browser-source/<file>"`, and the pull request body lists them.
- `second-run` names each test file that failed and then ran alone one more time. A file that fails two times fails the check.

- A line with `tree=DIRTY` is not evidence.
- Copy the line into the pull request body exactly.
- Each new tree needs a new line, also after a merge of the base branch.

## Cross review

The coordinator runs one cross review on the head of the review line, also for a ticket that Codex implements.

1. The coordinator makes a copy of the head with `git archive` in a new directory outside the repository. It puts the ticket, the pull request body, and the diff against the base in the copy as `REVIEW/ticket.md`, `REVIEW/pr-body.md`, and `REVIEW/pr.diff`. The copy has no `.git`, so a write of a reviewer cannot reach a checkout.
2. Three read-only reviewers work at the same time in the copy, each in a new context:
   - A Claude subagent of the coordinator session on Opus 5.6 at effort high.
   - A headless Codex run: `codex exec -s read-only --skip-git-repo-check -m gpt-6.3-astra -c model_reasoning_effort=xhigh -o <answer file> "$(cat <prompt file>)" < /dev/null`.
   - A headless Antigravity run: `agy -p "$(cat <prompt file>)" --model gemini-4-neon-high --sandbox --print-timeout 540s`. `agy usage` gives the quota. When Antigravity has no quota, the two other reviewers are the review.
3. Each reviewer gets this prompt from a prompt file:

   ```text
   You review pull request <number> of the StoryOS repository. Your working directory is a copy of the repository at the head of the pull request (commit <SHA>). Read only: change no file and run no command that writes.

   - REVIEW/ticket.md is the ticket that the pull request implements.
   - REVIEW/pr-body.md is the body of the pull request.
   - REVIEW/pr.diff is the diff against the base.
   - AGENTS.md and CODING_STANDARDS.md give the rules of the repository. For each thing that the change adds, use the Complexity section of CODING_STANDARDS.md.

   Question: Is it a well and clean implementation?

   Read the diff, the changed files, and the code around the change. An order of events that needs two or more coincidences is a NOTE. Answer with a list of findings. For each finding give the file and line, what is wrong, why it is wrong, and one of: MUST FIX, SHOULD FIX, NOTE. Say it plainly when you find nothing. Do not repeat the content of the pull request. The Check Evidence Line comes after the review, so its absence is not a finding.
   ```

4. The coordinator waits for the answers in the turn that starts the runs. It puts the findings together, removes each repeated finding, and examines each finding against the code. It posts one findings comment on the pull request with each finding and its decision: "fix", or the reason why not. For a finding on a line that the ticket does not change, the decision can be an issue that the coordinator opens. An order of events that needs two or more coincidences gets no fix: the pull request body records it as a Limit. A fix that adds a mechanism says what it deletes. Then the coordinator sends the comment to the executor.
5. After the final report, the coordinator examines each fix on the new head and posts the acceptance comment, which names the head.

## Merge gate

A pull request merges only when:

1. The GitHub `verify` check of the head passes.
2. A Check Evidence Line of `make check` or `make check-full` with `result=PASS` names the head or its tree.
3. The acceptance comment of the coordinator names the head. For an aggregate pull request: each batch of the integration branch had one cross review, and each finding that the coordinator decided to fix has a merged fix.

## Templates

Replace each `<...>` field. Write `none` for an empty field.

### Claim

```markdown
## Claim

- Owner: <executor session> for <coordinator session>, worktree `<absolute path>`, branch `<branch>`
- Contract: the current issue body and the current parent body
- Baseline: `main` at `<full SHA>`, integration base `<full SHA>` on `<integration branch>`
- Dependencies: <each blocker, its merge commit, and the ancestor check>
- Delivery: a pull request into `<integration branch>` for #<issue>. The coordinator merges it. The aggregate pull request closes the issue.
```

### Resolution

```markdown
## Resolution: <PASS or FAIL>

- Merge: PR #<number> merged into `<branch>` at `<short SHA>`. The PR head was `<short SHA>`.
- Evidence: `<Check Evidence Line of the head>`. GitHub `verify`: <result and run link>.
- Review: <findings comment link>, acceptance <acceptance comment link>.
- Criteria: <each acceptance criterion: met or not met, with the file, test, or command>.
- Out of scope: <each item that stays, with its owner issue>.
```

On the parent, the Merge line names the aggregate pull request and its merge commit and tree on `main`, and the Criteria line covers each user story and each child ticket.

## Parallel resources

Each worktree owns its source, `target/`, `node_modules/`, release package, and development database. Do not share these directories through symlinks. The coordinator limits the chains to the CPU and memory of the host.

### Heavy runs on a shared host

Before `make check` or `make check-full`, take the one slot. Run `mkdir -p <main checkout>/target/verify-slots`, then `mkdir <main checkout>/target/verify-slots/slot-1`. When `mkdir` fails, the slot is in use: wait. Put an owner file with your session and the command in the slot. After the run, remove the slot with `rm <owner file>`, then `rmdir <slot>`, each as one command.

When `make check-full` fails before an install, fix the cause in a pull request that names the failed files in `TESTS`. The whole check does not run again for that install.

With more than one chain, each heavy run waits for the `TURN` of the coordinator to `HEAVY REQUEST <command> head <SHA>`. The answer to a `HOLD` is `ACK HOLD`. Each of these messages names the head.

### Development PostgreSQL

- `scripts/dev-postgres.sh with <command> ...` runs a command with a new, unique database and gives its environment to the child. It removes the container and its anonymous volume on success, failure, or interruption.
- For interactive development, use `up --interactive`, then `reload`, `env`, and `down`. These commands use the canonical checkout path. `down` also removes the anonymous data volume.
- Do not share database environment variables between worktrees.
- The executor names the prefix lead of its store tests after a search for its string, hex, and UUID suffix forms.

### One exact-dist journey file

Change `FILE` to the journey under `apps/web/`. They need a clean tree, Docker, and Google Chrome Stable.

```sh
python3 scripts/package-release.py
FILE=test/browser-exact-dist/production-host.integration.test.ts sh -ec '
  repository_root=$PWD; . scripts/lib/exact-dist.sh; container=storyos-journey-$$
  trap "stop_exact_dist_server; docker rm -fv $container >/dev/null 2>&1 || true" EXIT
  require_release_package; prepare_server_database "$container"; reset_exact_dist_fixture "$container"
  if exact_dist_ai_disabled_journey "$FILE"; then start_exact_dist_server ""; else start_exact_dist_server; fi
  pnpm --dir apps/web exec vitest run --project browser-exact-dist "$FILE"'
```

## Live model requests

`admit_qualified` in `crates/storyos-core/src/create_admission.rs` admits a request on a pending profile only when the `runtime_qualification` of the External Contract Compatibility Decision is `qualification_authorized` ([ADR 0049](../adr/0049-admit-an-author-authorized-runtime-qualification.md)).

1. Before the run, write the plan: the purpose and the planned number of requests. Automatic requests, for example a recovery `Retrieve`, count. When the ticket names a token limit, the plan also gives the expected reported input of each request and the total. A request with a prior reference has the full conversation as its input. When the total is above the limit, send the plan to the coordinator and wait for the answer.
2. Send the requests.
3. Log each request: the time, the request ID, and the result.
4. Keep the raw evidence on a Git tag. The tag has the wire payloads and the Server and Worker logs, and no second copy of a public read. Before the push, examine each file for a key, an e-mail address, and a home path. The record of the run names the tag.

Stop and report to the coordinator only for an anomaly: an unexpected status, more requests than the plan, or an unexpected time or cost.

The plan comment has each item that the plan criterion names. When a new instruction text did not give its effect, send the findings before the review line. A second run that the ticket does not name needs the answer of the author.

## Cleanup

Before the session ends, stop each process that you started: each background wait, each Codex broker and app server of a manual Codex call, each development server, each disposable database, and each heavy-run slot.

Keep the author's own `ChatGPT.app` and `CodexCLI.app` processes running.
