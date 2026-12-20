# Pull request checkout for GitHub verification, 2026-12-20

## Test design

[Test a smaller checkout for GitHub verification](https://github.com/FrankQDWang/StoryOS/issues/2449)
compares the full checkout with a checkout of the merge commit and both parents.
The decision applies to the [verify workflow](../../.github/workflows/verify.yml) at integration
commit `5bd9244ac912171291ee246f47efc752b55ccb2c`. Local commands can still need more history.

1. Let the regular job run on this pull request. Use its Rust cache key in read-only trials.
2. Run three complete GitHub jobs per depth on one pull request merge commit. Keep the regular
   job. Match the cache result and the source tree. Compare checkout time and job time separately.
3. Compare the parents, merge base, changed paths, and tree at both depths. Examine Git reads in
   the fast tier. In separate local copies, introduce a whitespace error, a stale generated contract,
   and a failure in a required command. Check the exit code and the evidence line.
4. Keep full history if any gate loses coverage or if the time saved in the job is uncertain.
   Remove the trial jobs before the final verification.
