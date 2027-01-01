# StoryOS coding standards

Read this file before you change Rust code, a test, a generated artifact, or a contract. A reviewer compares a diff with `AGENTS.md`, this file, the glossary (`GLOSSARY.md` and its area files under `docs/glossary/`), and ASD-STE100.

Put a new coding rule in this file and a new operating rule in `AGENTS.md`. These rules are complete in StoryOS. Use this file as their source, not a `.reference/` copy.

A uniform Rust style keeps boundaries, call sites, and reviews legible across the workspace.

## Format and lint

`rustfmt.toml` and the Clippy lints in `Cargo.toml` own format, inline `format!` arguments, collapsed `if` statements, and method references.

## Call sites

- Give each call site a self-documenting shape, not `foo(false)` or `bar(None)`. Prefer an enum, a newtype, a method with a clear name, or a similar idiomatic shape to a `bool` or an ambiguous `Option` parameter.
- Add a comment to a string or char literal only when it adds real clarity.

## API design

- Make `match` statements exhaustive when possible, with no wildcard arm.
- Give each new trait a doc comment that explains its role and how implementations use it.
- Spell the future contract of an async trait method explicitly: `fn foo(&self, ...) -> impl std::future::Future<Output = T> + Send;`.
- An implementation can use `async fn foo(&self, ...) -> T` when it satisfies that contract.
- Avoid `#[async_trait]` and `#[allow(async_fn_in_trait)]` in Rust traits.
- Prefer private modules and an explicitly exported public crate API.
- Keep crate API surfaces as small as possible. Keep test-only functions out of the crate API and the main implementation.

## Crates and modules

- Put a new concept in the crate that owns it. Introduce a focused crate when that gives a clearer dependency boundary. Do not grow a central Agent crate only because it is convenient.
- Inline a small helper method that only one call site uses.
- Keep a Rust module under 500 LoC, without its tests. Add a new module in preference to a larger existing module.
- When a file is larger than approximately 800 LoC, put new functionality in a new module. Extend the file only for a strong documented reason. This rule is also for a source file of the Web Client.
- When you extract code from a large module, move its tests and its module and type docs with it. Then the invariants stay near the code that owns them.

## Observability

- Add a span only to a boundary function ([ADR 0047](docs/adr/0047-write-server-and-worker-diagnostic-projections-as-json-lines-to-stderr.md)). These are the HTTP request middleware, the `command_sequence` entries, the Worker claims, and the Model Gateway dispatch with its port implementations. The `prepare` and `exchange` of the MCP client are also boundary functions. The listener connection has no span, and it records only the three events of `crates/storyos-adapter-postgres/src/listener_connection.rs`.
- Instrument a boundary function at its definition with `#[tracing::instrument(skip_all, fields(...))]`. Attach no span to a future with `.instrument(...)` at a call site.
- The Run Watch (`crates/storyos-server/src/run_watch.rs`) writes one `info` event outside a span at the end of each watch. It records only `project_id`, `run_id`, `events`, `last_sent_at`, and `outcome`.
- The `fields(...)` of the `#[tracing::instrument]` attribute of a boundary function declare the fields of its span, for example in `crates/storyos-server/src/request_span.rs`. The macro call of an event declares the fields of the event. Record no other field.
- Each field value is a literal or a `DiagnosticField` value (`crates/storyos-application/src/diagnostics.rs`). Never record the `Display` or `Debug` text of a value or an error.
- Before you add instrumentation, find whether the callee, or the implementation method it directly delegates to, already has it.

## Tests

- Prove a behavior only at its Behavior Owner. Do not prove it again at another test layer. The Behavior Owners are:
  - `storyos-core` and `storyos-application` unit tests: the pure rules of a command, its outcome for each input.
  - `storyos-adapter-postgres` tests: the SQL semantics, the stored records, replay, retry, rollback, and damaged or historical stored evidence. Inside them, `command_sequence_tests/` owns the generic guarantees of the command sequence for each command row. A per-command adapter test owns only the classification and the effect rows of its command, its scope isolation, and its own refusals.
  - `storyos-server` unit tests: the HTTP answer of an error that an HTTP test cannot make without a change to stored rows.
  - HTTP tests under `apps/web/test/node-postgresql/`: the wire contract. These are the Smoke Check table, one Profile Probe for each settlement profile, for Author Undo compensation, and for export admission, and the files of cross-cutting HTTP behavior, for example host, Origin, streams, Snapshot, diagnostics, Worker flows, exports, and process cuts. An HTTP test uses the helpers of `apps/web/test/support/http-harness.ts` and does not copy them, and a test file starts one Server for the file when its tests allow it. A Profile Probe does not change the stored rows of a command, its acknowledgement, or its evidence with SQL. Exception: the `altered_candidate` test of `acceptance-refusal-http.integration.test.ts` changes a stored candidate with SQL and proves that outcome through HTTP, because the recovery seed runs it and no adapter test changes a stored candidate. It stays until an adapter test owns the outcome and the seed makes the condition in another way.
  - Browser-source tests: the Web Client.
  - Exact-dist journeys: an end-to-end path through the packaged release.
- Add a test only for a realistic observable regression, a non-trivial invariant or boundary, or a concrete bug. A code change or a coverage increase alone is not a reason for a test.
- Prefer existing coverage at the public behavior boundary.
- A change to Agent Loop behavior, tool execution, authorization, recovery, or other user-visible Agent semantics requires integration tests at the public boundary.
- Compare the equality of entire objects in preference to fields one by one.
- Test observable behavior. Do not add tests that copy literals, mappings, obvious control flow, implementation details, or statically defined values.
- A change of only the look (a size, an alignment, a space, a colour) gets no test.
- Add a test for a removed feature only when the absence is itself a contract.
- For a change of a state or of an order of events, write the case table before the first push and put it in the pull request body: one row for each state, with each action of the author and each answer of the Server in that state. Each cell names its test, or the reason why the case cannot occur.
- Use deterministic coordination or controlled scheduling for concurrent work. Use a sleep only when no deterministic wait is available.
- Use existing test helpers when they make a test shorter and easier to read.
- Pass environment-derived flags or dependencies from above, in place of a change to the process environment in a test.
- A fake of an external destination (a model, a tool, or an embedding destination) refuses each request that the real destination refuses by a rule of a tracked contract. A fake that accepts such a request hides the defect from each test that uses it. This rule is about these fakes only.
- A fake Server of a Web test serves only the exact requests that its test sends. An exact request has the method and the path with the Project and the target of the test. The fake records each other request and throws, and the test asserts that the record is empty. For its exact requests, the fake answers as its test needs, and it can keep a rule of the Server that its test is about. When a test is about one refusal, the fake gives that one answer for that exact request.
- For the requests that its test sends, a rule that a fake Server keeps gives the answer of the Server. A wrong answer for such a request is a defect. A part of a fake that no request of its tests reaches is not a subject of a review. The absence of another rule of the Server in a fake is not a defect, and a review does not ask for it.
- The fake Server rule applies to a new fake and to a fake whose routes a ticket changes. For a finding about a fake that the ticket does not change, the decision of the coordinator is not "fix".
- A new or changed Web test uses a shared fake Server of `apps/web/test/browser-source/` when one serves the routes of the test. The test file does not make a second fake of those routes. When the shared fake does not have an answer that the test needs, add the answer to the shared fake. The pull request body gives the place in the contract or in the Server code that gives the answer.
- When a ticket asks for a mutation row of a Web test, the pull request body has the output of `scripts/mutation-rows.py` for the head, and a row that a person made is not evidence.
- In `storyos-adapter-postgres`, the first statement of each `#[ignore]` test of the lib target is `let _test_guard = ...AUTHOR_EDIT_TEST_LOCK.lock().await;`. Keep the guard to the end of the test. A damaged evidence test drops or disables a database check under this lock, so write it only in the lib target. `postgres_test_lock_tests.rs` checks this rule.
- A store test that changes a row with no Project scope, such as a Model Registration head, puts the row back before it ends. `put_back_after` of `src/shared_tests/shared_rows.rs` of the store crate puts it back also when the test fails.
- Put a new test module in a separate sibling file. Use an explicit `#[path = "..._tests.rs"]` attribute that gives the file a descriptive name:

  ```rust
  #[cfg(test)]
  #[path = "parser_tests.rs"]
  mod tests;
  ```

- This applies only to a new test module. Keep an existing inline `#[cfg(test)] mod tests { ... }` module where it is when this convention is the only reason to move it.

## Check scripts

- The scripts under `scripts/` that run the checks are development tools for one host. A script handles one fault at a time: a process that ends, a command that does not return, or a signal that does not arrive.
- A path that needs two faults at the same time is not a defect. A process ID that the system gives to another process between two steps of the script is not a defect.
- `make check` prints the change report of `scripts/change-report.py`. The pull request body answers each item of the report: the test that now proves the rule of a removed test, the reason for a fixed wait, the row of the runtime component table for a candidate or the reason why it is no runtime component, and the reason for more lines in a long file.

## Project commands

- A project command claims one idempotency key and settles one Author Command Admission; `deleteProject` keeps no key and no Receipt ([ADR 0165](docs/adr/0165-admit-each-command-with-no-command-challenge.md)). The Author Edit settles through `settle_in_one_transaction`. Each other command settles through `command_sequence` in `storyos-adapter-postgres`. Do not write its transaction, its replay query, an application Store trait, or a binding self-check. These operations stay outside the sequence: `createEditorSession` and the Worker settlement of an admitted export.
- Implement `ProjectCommand` for a command that settles in one transaction. Declare its six types: `Error`, `Profile` (a `SettlementProfile`), `Plan`, `Applied`, `Settlement` (the settlement type of the application crate), and `Reads` (the facts that `read` gives to `classify`). Declare one `CommandSpec`: the command kind, the applied variants, the Activity kind, the replay effect query, the `CommandResponse` value, and the constant Receipt payload. The sequence runs a command that lost a race again, up to three runs, so a command declares no refusal for a race. Implement `read`, `classify`, `apply`, and `decode`. `read` sends the reads with the claim of the key. `apply` sends no statement: it gives the writes in `CommandWrite::rows`, and the rows that refer to the records of the profile in `after_authority`. The sequence sends the writes in one group, so make each identity before the group, and do not let a write wait for the answer of another write. Only a read that needs an answer of `read` goes in `classify`, in one group ([ADR 0165](docs/adr/0165-admit-each-command-with-no-command-challenge.md)). Override `applied_receipt`, `missing_admission`, or `check_replay_binding` only when the command needs it.
- A zero-authority outcome that writes effect rows gives them in `Classification::zero_rows`. An outcome that returns an effect gives it in its `ZeroReceipt`, with an Activity record when it writes one, and the command overrides `decode_zero_authority_effect`.
- Name the command kind with a `storyos_contracts::CommandKind` variant. Do not write a command kind string.
- An applied variant that writes a Forward Author Action names its own `ForwardCommand` entry. Give that entry its Author Undo Disposition in `ForwardCommand::disposition`: a compensation in the module of the forward command, or a Barrier.
- Add rows to the table-driven contract suite (`command_sequence_tests/`) for each applied variant and zero-authority outcome. The rows prove replay equality, the declared records only, rollback, an in-progress exact retry, pre-capture versus damaged evidence, a race that each run loses, and the missing Admission.

## Migrations

- The baseline is frozen ([ADR 0104](docs/adr/0104-run-the-personal-instance-of-the-author-on-the-hosted-topology-with-a-proxy-password-the-model-key-on-the-server-and-a-frozen-baseline.md)). Storage Activation refuses an upgrade when the path or the checksum of a recorded file changed (`later_sources` in `crates/storyos-adapter-postgres/src/storage_activation.rs`). A ticket that changes the schema adds one forward file to `crates/storyos-adapter-postgres/migrations/`, with the next number. It does not edit `0000_roles.sql`, `0001_release_1_baseline.sql`, or an earlier forward file.
- A forward file runs as the admin login in an upgrade, and as `storyos_owner` after the baseline in a first activation. Thus its first statement sets its role: `SET LOCAL ROLE storyos_owner;`, or `RESET ROLE;` for statements that need the admin login. A file does not set the role for a later file.

## Comments and documentation

- Prefer no comment. A comment that stays gives one non-obvious reason in one line. Code changes later, and comments do not.
- Document a public API by its observable contract, in one line where possible. Leave incidental implementation details out.

## Contracts and generated artifacts

- Treat a change to ToolSpec, MCP adapters, Skill manifests, Artifact and Run events, external APIs, configuration, persisted data, or recovery formats as a contract change. Review its breaking and migration impact explicitly.
- Each request text or surface text that a decision requires has one test that asserts the text. A change that removes or replaces the code of that text keeps the test.
- Editable sources own deterministic generated artifacts. Change and stage a generated artifact with the editable source that produces it.
- Regenerate it with the StoryOS-owned command, classify its diff separately from hand-written lines, and review the generated diff for drift.
- Describe a public operation as one row of the operation table `OPERATION_TABLE` in `storyos-contracts` ([ADR 0081](docs/adr/0081-generate-the-contract-artifacts-from-one-operation-table.md)). Put only the hand fields in the row. Do not write OpenAPI, JSON Schema, TypeScript, or fixture code for one operation.

## Complexity

The default: a request reads the source directly, does its work in the request, and keeps state only in the source. For the Web Client the source is the Server. For the Server it is PostgreSQL, the provider, or the deployment file. Remove first at run time: each new runtime component, also a correct one, brings the four questions below, and components combine.

Examine each part of a change by layer. A part in more than one layer passes each of them.

| Layer | Examples | Rule |
|---|---|---|
| Code | More types, a wrapper, a local abstraction | Permitted. The cost stays in the module, and a later change is cheap. |
| Architecture | A general framework, a new layer, a new configuration option | Name two places in this change that use it now. |
| Run time | A thing with its own state or its own time of execution: a copy of data (a cache, a kept result, a kept copy of a Chapter or of a read), an asynchronous task, a timer, a queue, state that tabs or Server instances share, a setting that changes during operation | A row in the runtime component table. |

A new thing in a present database, store, or scheduler is also a new runtime component. Only the use of a present ability with no new data and no new task is "the present state is sufficient". Data that the product must keep and whose source is StoryOS, such as a Revision or the Local Edit Journal, is not a copy. In the Web Client, state that only one part has and only that part shows is code, not a runtime component.

The runtime component table is in the pull request body, and in the plan when the ticket has one. A change with no new runtime component says so in one line: `Runtime components: none`. Each row has:

1. The component and its module.
2. The reason, one of three: the product step needs it (a save after an idle time); a required number (a delay, a quantity, reliability); a limit of the source (a rate limit of the provider, the connection limit of the pooler). The reason names a criterion, an ADR, a decision of the author, or a measurement.
3. The difference from the default: the value without the component, measured or estimated, and where it comes from. Necessary when the reason is a number.
4. Four answers, along its flow with what is before and after it:
   - What happens when its state and the source disagree.
   - How it recovers after a failure.
   - The order of install and rollback.
   - How to tell a fault in this component from a fault before or after it.

A reason is verified or is a decision of the author. With only an estimate, use the default. When the executor thinks that the component is necessary, it asks the coordinator, and a question about the product or a number goes to the author.

This section is for a component that a change adds. A component from before 2026-12-24 needs no table.

## Change size

- Count only the added lines. Deleted lines and mechanical changes, for example a generated artifact, do not count.
- Keep a change at or below 10,000 added lines.
- A ticket that must add more than 10,000 counted lines is split before dispatch. The author approves a larger ticket only when the lines above the limit are mechanical or generated.
- The reviewer judges the size. No script reports it.
- Base the staging suggestion on the actual diff, dependencies, and affected call sites.
