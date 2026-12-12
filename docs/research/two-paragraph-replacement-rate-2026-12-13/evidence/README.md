# Raw evidence of the second measurement of #1980 (2026-12-13)

The record is the result comment on issue #1980. The plan is `plan.md`, also on the issue before the first live request. The product is the release package of `make release-package` on clean `main` `7f2b26dc888f81cca0fc57a3918bc5055b0f1403` (tree `9bcc7495a91aa315c5d7db6889114693d7f5d831`, manifest `sha256:2c8b891ae565af0e3302db51e759882241376eeb8022c74ae2b570819a852db8`), Registration `018f0000-0000-7001-8000-00000000fa35`, mapping `storyos.volcengine-agent-plan.responses.create.v20`, effort `medium`. This tag commit has one parent: that `main` commit.

- `request-guard.sql`, `run.sh`, `live.ts`: the request guard and the scripts of the tag `evidence/two-paragraph-replacement-rate-2026-12-11`. One change: `live.ts` writes the text of the Chapter with `replace_block_selection` on the first Block of the empty Chapter, because an authoritative edit is a Block replacement since #2229.
- `classes.json`: the class of each Run, the reason, each `propose_edit` call with its arguments, each refused call with its refusal label, the final answer, and the Acceptance.
- `rehearsal-refused/`: the first rehearsal on `host_fake`. It stopped at the write of the first Chapter with `unsupported_intent_shape`, before a model request. No live request.
- `rehearsal/`: the rehearsal on `host_fake` with the changed script (10 Runs, 10 fake requests, no stop).
- `run/`: the measurement: one disposable database, 10 Projects, 10 Runs of the author, 22 live model requests.

Live model requests in all: 22, in the cap of 60. No provider refusal, no request above 100,000 input tokens (the largest had 7,439), and no Run with more than 6 requests (the largest had 4).

Each run folder has the script log (`loader.log`), the Server log, the Worker log, the wire payloads (`wire/P<n>-<form>-M<k>.json`: Project n, the k-th Model Attempt of its Run), `wire-index.json`, the Model Attempts with their items, the ToolCalls, the stored Runs, the guard log, `requests.json`, and `measures.json`.

The tag holds no database dump, no Project Export Archive, and no key. Each file was examined for a key, an e-mail address, and a home path with `grep`: key words (bearer, authorization, api key, secret, password, access key), an e-mail pattern, home and temporary paths, and each token of 32 or more characters that is not a UUID, a name, a commit or tree hash, the manifest digest, or a reference of the provider (`resp_`, `rs_`, `fc_`, `call_`, `msg_`). The only hit is the test-only Command Challenge secret constant of `run.sh`.
