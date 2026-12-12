# Raw evidence of the measurement of #1980 (2026-12-12)

The record is the result comment on issue #1980. The plan is `plan.md`, also on the issue before the first live request. The product is the release package of `make release-package` on clean `main` `9432dc7637e85e3a452c2e7f676f47ddf16f1228` (tree `e00f329fb3be7cedc83082d873a1c6017d99b781`, manifest `sha256:fc0b9bb5e31fe43087f749843cac19fbaf8495180b3e2d1d0e1ebbf02d5f090e`), Registration `018f0000-0000-7001-8000-00000000fa33`, mapping `storyos.volcengine-agent-plan.responses.create.v18`, effort `medium`. This tag commit has one parent: that `main` commit.

- `request-guard.sql`, `run.sh`, `live.ts`: the request guard and the scripts, from the tag `evidence/proposal-misread-rate-2026-12-11`. The changes: the scenario of #1980 (10 Projects, one Chapter and one Run of the author each, form A in the odd Projects and form B in the even Projects, the request of the issue word for word); the Acceptance of a Proposal whose candidate texts are the two paragraphs and nothing else (white space does not count); the raw arguments text of each `propose_edit` call in `measures.json`; `requests.json`; the stored `rejection` text of each Model Attempt; the guard limits (6 requests of one Run, 1 Run of the author in one Project, 10 in all); the stop at 100,000 input tokens; the stop at a guard refusal that the Worker logs as SQL state `P0001`.
- `classes.json`: the class of each Run, the reason, each refused `propose_edit` call with its arguments text and the refusal sentence, the final answer, and the Acceptance.
- `rehearsal/`: the rehearsal on `host_fake` with the same scenario (10 Runs, 10 fake requests, no stop).
- `refused-request-1/`: the first live run, stopped at its first request: the provider refused it at once. The script of that run did not keep the rejection text.
- `refused-request-2/`: one probe Run in a new database: refused at once with `http_400:InvalidSubscription`. The author then made the subscription valid again.
- `probe/`: one probe Run in a new database with a cap of 1 request: the request passed. The guard refused the second request of the Run in the database, so it was not sent, and the script stopped after 15 minutes.
- `run/`: the measurement: one disposable database, 10 Projects, 10 Runs of the author, 23 model requests.

Live model requests in all: 26 (2 refused, 1 probe, 23 in `run/`), in the cap of 60.

Each run folder has the script log (`loader.log`), the Server log, the Worker log, the wire payloads (`wire/P<n>-<form>-M<k>.json`: Project n, the k-th Model Attempt of its Run), `wire-index.json`, the Model Attempts with their items, the ToolCalls, the stored Runs, the guard log, `requests.json`, and `measures.json`.

The tag holds no database dump, no Project Export Archive, and no key. Each file was examined for a key, an e-mail address, and a home path with `grep`: key words (bearer, authorization, api key, secret, password, access key), an e-mail pattern, home and temporary paths, and each token of 32 or more characters that is not a UUID, a name, a commit or tree hash, the manifest digest, or a reference of the provider (`resp_`, `rs_`, `fc_`, `call_`). The only hit is the test-only Command Challenge secret constant of `run.sh`.
