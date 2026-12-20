# Pull request checkout for GitHub verification, 2026-12-20

**Keep the full checkout.** Depth 2 reduced checkout time in both attempts. The first
attempt showed a large change in total job time. The repeat did not confirm that change.
Keep the required job, permissions, failure conditions, and local history as they are.
The trial jobs and one inaccurate workflow comment were removed. Count no saving for the complete job.

[Test a smaller checkout for GitHub verification](https://github.com/FrankQDWang/StoryOS/issues/2449)
compared the [verify workflow](../../.github/workflows/verify.yml) at integration commit
`5bd9244ac912171291ee246f47efc752b55ccb2c` with a checkout of the merge and its two parents.

## Merge input

At the time of the comparison, [pull request 2475](https://github.com/FrankQDWang/StoryOS/pull/2475) had two
commits. The first added the plan. The second added [six trial jobs](https://github.com/FrankQDWang/StoryOS/blob/2b9a31d9061228dceef8ec256fe500127d1502c7/.github/workflows/verify.yml#L57)
for this pull request only. The required `verify` job ran unchanged.

| Input | Value in both checkouts |
| --- | --- |
| `refs/pull/2475/merge` at the time of the run | `36ca5d1ca58ffc52d6cad4d67ec91aff7714bc9d` |
| Merge tree | `574eb734c1bb5e5291e2eb222a4f9bbd5bc50a73` |
| First parent and `git merge-base HEAD^1 HEAD` | `5bd9244ac912171291ee246f47efc752b55ccb2c` |
| Second parent | `2b9a31d9061228dceef8ec256fe500127d1502c7` |

The changed paths were `.github/workflows/verify.yml` and
`docs/research/verification-checkout-2026-12-20.md`. Two fresh local repositories fetched
that merge reference without tags. The complete `git diff --raw --no-abbrev HEAD^1 --` output
matched. The full fetch had 6,414 reachable commits and 62.57 MiB in packs. Depth 2 had three
reachable commits and 7.52 MiB in packs. These are local disk sizes. GitHub can fetch other refs.

## Complete GitHub jobs

The [first job](https://github.com/FrankQDWang/StoryOS/actions/runs/50646858015/job/156279310886)
populated the Rust cache for the pull request. Each comparison job read that cache with
`shared-key: verify` and `save-if: false`. All jobs in the comparison reported an exact match on
`v0-rust-verify-Linux-x64-43f10ad8-f0a35e94` (220,974,473 bytes).
They used Ubuntu 26.04 image `20261214.36.1`, Rust 1.98.1, Node 24, and pnpm 11.21.0.
The Node action had package caching off. Each pnpm install downloaded 202 packages and reused none.
Permissions stayed at `contents: read`. Checkout used `github.sha` and
`persist-credentials: false`.

[Attempt 1](https://github.com/FrankQDWang/StoryOS/actions/runs/50647222787/attempts/1)
ran three jobs per depth. The fast step varied by more than the checkout saving.
[Attempt 2](https://github.com/FrankQDWang/StoryOS/actions/runs/50647222787/attempts/2)
repeated the same jobs on the same merge to test this result. All times below are seconds
from the GitHub job and step timestamps. The job includes setup, the fast tier, a print of
the merge inputs in the trial jobs, and cleanup. It excludes time in the queue.
The regular `verify` job is a separate reference in each attempt.

| Attempt | Checkout | Checkout step | Fast step | Complete job |
| --- | --- | --- | --- | --- |
| 1 | Full | 5, 4, 4 | 101, 95, 99 | 133, 136, 130 |
| 1 | Depth 2 | 3, 2, 2 | 70, 73, 82 | 122, 99, 113 |
| 1 | Regular full job | 5 | 78 | 106 |
| 2 | Full | 5, 5, 5 | 93, 67, 92 | 134, 120, 127 |
| 2 | Depth 2 | 2, 3, 2 | 107, 88, 72 | 141, 117, 125 |
| 2 | Regular full job | 6 | 72 | 124 |

The table lists samples 1, 2, and 3 in order. The six full checkouts took 4 to 5 s
(median 5 s). The six at depth 2 took 2 to 3 s (median 2 s). Complete jobs took 120 to 136 s (median 131.5 s) for full
history and 99 to 141 s (median 119.5 s) for depth 2.

The strongest case for depth 2 is the smaller local pack and the consistent checkout saving.
In attempt 1 the whole job median fell from 133 to 113 s, but the fast step median fell
from 99 to 73 s. The regular full job took only 106 s. In attempt 2 the whole job median
fell from 127 to 125 s and the mean **increased** from 127 to 127.67 s. The fast step took
67 to 107 s across that attempt. Each job ran on a separate runner. The fast step started
after checkout and ran the same commands on the same tree. Its variation exceeded the
2 to 3 s difference in checkout medians. With six jobs per depth on one tree, we cannot
attribute the overall difference to the checkout. Repeat on new trees if the
checkout grows enough to change job time consistently. Keep all gates in that comparison.

## Coverage and failure checks

The [fast tier](../../Makefile) runs the Web source guards, Rust format check, Clippy,
frozen pnpm install, Web type checks, and Node contract tests. It then checks generated artifacts,
workspace boundaries, transaction control, store test IDs, tracing, and whitespace. The same
two package-dependent tests stay in the package lane. Both trials used the entire fast tier.

I ran `GIT_TRACE2_EVENT=<absolute-log-path> make check-fast BASE=HEAD^1` in each local checkout.
The clean runs used the same Git commands. The evidence script read status, HEAD, and its tree.
The tracing guard read the repository root and file list. The whitespace gate found the first
parent and ran `git diff --check` against it. The removed comment said the generated check read earlier commits.
The current [generated artifact check](../../crates/storyos-contracts/src/release1_artifacts.rs#L139)
compares generated bytes with the files on disk.

Keep full history locally. The [provider upgrade check](../../scripts/verify-project-scope.sh#L852)
uses `git ls-tree` and `git show` at `8901e320a31e6ba131d11e796cef27790ed36981`.
I read all three migration files and the route catalog in the full checkout and the local
worktree. At depth 2 the migration list and catalog reads both exited 128. The GitHub fast
tier does not run that upgrade check.

For each local fault I started from the clean merge, changed one file, and made a local
merge commit with the same two parents. I ran the same command in a clean working tree,
recorded the exit code and Check Evidence Line, then returned to the original merge.
No fault went to GitHub.

| Input | Detector | Full history | Depth 2 |
| --- | --- | --- | --- |
| Unchanged merge | All fast checks, 629 Node tests | 0 PASS | 0 PASS |
| Append a line with one trailing space to this report | `git diff --check` reports trailing whitespace | 2 FAIL | 2 FAIL |
| Append `# Stale` to `generated/openapi/storyos-public-release-1.yaml` | `storyos-contracts check` reports a stale file | 2 FAIL | 2 FAIL |
| Change 14 to 15 in the expected counts in `apps/web/test/node-contract/chapter-character-count.test.ts` | Vitest reports one failed test and 628 passes | 2 FAIL | 2 FAIL |

## Repeat the comparison

Use [the trial configuration](https://github.com/FrankQDWang/StoryOS/blob/2b9a31d9061228dceef8ec256fe500127d1502c7/.github/workflows/verify.yml)
on a new multi-commit pull request. Keep the regular job. Set the trial condition to that
pull request and its branches. Run the regular job first to populate the cache. Add the
trial jobs and run the workflow. Run it again on the same merge without a push. Keep both
attempts, including the regular job as a separate reference in each.

The commands below read both original attempts while GitHub retains the logs. Each row gives
the attempt, job, checkout seconds, fast step seconds, complete job seconds, and verdict.
Compare the image, Rust cache key, exact match, bytes, pnpm reuse and download counts,
and merge commit and tree in each log. Keep different cache conditions in separate groups.

```sh
repo=FrankQDWang/StoryOS
run=50647222787
for attempt in 1 2; do
  gh api "repos/$repo/actions/runs/$run/attempts/$attempt/jobs" --jq '
    def seconds: (.completed_at | fromdateiso8601) - (.started_at | fromdateiso8601);
    def step($name): .steps[] | select(.name == $name) | seconds;
    .jobs | sort_by(.name)[] |
    [.run_attempt, .name, step("Run actions/checkout@v5"), step("Run make check-fast"), seconds, .conclusion]'
  gh run view "$run" --repo "$repo" --attempt "$attempt" --log |
    grep -E 'Image: ubuntu|Version: [0-9]{8}\.[0-9]+\.[0-9]+|Restored from cache key|Cache Size:|reused .*downloaded .*done|Check Evidence Line:'
done
```

The merge ref moves on a push. For a local repeat, use two fresh repositories while the ref is
current. In each, fetch `refs/pull/<number>/merge` with `git fetch --no-tags`, adding
`--depth=2` in the second. Check out `FETCH_HEAD` detached. Record
`git rev-parse HEAD HEAD^1 HEAD^2 HEAD^{tree}` and compare the raw diff. For each fault,
stage just the listed edit and use `git commit-tree` with the two original parents. Check out that commit detached for the test.
