# Glossary: ToolSpec, Tool Gateway, and MCP

This file is one design area of the [StoryOS glossary](../../GLOSSARY.md).

## Language

**StoryOS ToolSpec**:
The provider-neutral, versioned semantic contract for one Tool, consisting only of its callable input, output, and error contract, Destination Context Intake Contract, Tool Effect Envelope, execution policy, and result and provenance rules. Implementation source belongs to Tool Registration and credential bindings belong to scoped project-use records, while project enablement, provider compatibility, Exposure, grants, Approval, pricing, and invocation state remain separate dynamic records.
_Avoid_: Provider function schema, Tool Registration, installed tool, ToolCall

**Destination Context Intake Contract**:
The exact provider-neutral fields, data categories, source classes, Purpose, and hard bounds one non-model Tool, MCP server, embedding service, telemetry sink, or other destination may receive, with no Ambient Context. Required project data is supplied only through explicit inputs or governed StoryOS-controlled references under one Project Scope, and the Contract grants neither source access, Capability, nor Disclosure Eligibility.
_Avoid_: Full prompt forwarding, implicit Transcript, inherited model context, arbitrary project read

**Ambient Context**:
Any Transcript, Project Instruction, Working Target, Agent Memory, project data, or other surrounding content supplied to a non-model destination without an exact Destination Context Intake Contract field and current minimum-necessary decision. Ambient Context is prohibited even when the destination shares a Provider, process, network connection, or AgentRun.
_Avoid_: Convenience metadata, default Tool context, provider session state

**Provider-hosted Operation**:
Work that a model Provider does inside a Model Attempt with its own hosted Tools. StoryOS performs no Provider-hosted Operation: a StoryOS model request carries no Provider-side tool ([ADR 0084](../adr/0084-execute-the-research-tool-in-storyos-and-perform-no-provider-hosted-operation.md)).
_Avoid_: StoryOS ToolCall, AgentRun, Agent Decision, Provider session, per-step Host approval

**Telemetry Disclosure**:
An Outbound Disclosure to a traces, metrics, logs, debug, crash-reporting, or support destination, defaulting to sanitized operational categories, identifiers, timings, and digests rather than project prose, prompts, research, Tool results, Project Instructions, or credentials. It is independently current-eligibility and Redaction checked, never enters Project Export or Restore, and telemetry's diagnostic purpose never grants ambient access to durable Run or Artifact payloads.
_Avoid_: Model Telemetry Projection, debug upload, support bundle as permission

**Tool Discovery Record**:
An immutable observation of a third-party Tool contract and source identity before StoryOS has assigned trusted Host semantics. It has no Tool Registration identity, project enablement, Exposure, or execution authority; explicit StoryOS-controlled mapping may use it to create a new Tool Registration.
_Avoid_: Tool Registration, installed tool, trusted ToolSpec

**Tool Registration**:
The host-owned, versioned record that binds a built-in implementation or exact Tool Discovery Record to its trusted StoryOS ToolSpec, implementation source, and adapter rules. Its lifecycle is active, quarantined, or retired; discovery and the Project Destination Grant remain separate records.
_Avoid_: Tool Discovery Record, Project Tool Enablement, Tool Exposure

**Host Tool**:
A Tool whose Tool Registration binds a built-in implementation that StoryOS executes in its own process ([ADR 0091](../adr/0091-replace-the-typed-reply-form-with-host-tools-and-end-each-run-with-an-explicit-finish-call.md)). It has no external destination, so its ToolCall has no Destination Attempt and no Outbound Disclosure Event. Its ToolCall, its validation, and its result are the same records as those of each other Tool, and it gives the Agent no authority. `hybrid_search_manuscript` ([ADR 0095](../adr/0095-give-the-agent-the-whole-manuscript-through-host-tools-and-add-a-hybrid-search-with-pgvector-and-a-volcengine-embedding-model.md)) sends one embedding request of its question before its result, and that request has its own Embedding Attempt.
_Avoid_: Built-in command, Provider-hosted Tool, MCP tool, Agent Decision kind

**Project Tool Enablement**:
No Project selection enables or disables a Tool Registration. `createAgentRun` binds the offered research Registration of the deployment, and the Project Destination Grant `research_tool_v1` holds the use authorization.
_Avoid_: research switch, Tool Registration, Tool Exposure, Capability Grant

**Tool Contract Drift**:
The condition in which a Tool Registration's pinned implementation identity, trusted model-visible callable contract, input or output contract, or trusted adapter mapping no longer matches the currently discovered implementation. An input schema is Drift only when a request of StoryOS can fail on it: a property that the Registration sends is absent, the schema of such a property without its descriptions is different, the schema requires a property that a request does not always send, or another top-level keyword that can constrain a request is different. Each other change of an input schema is a recorded change, and the call continues ([ADR 0141](../adr/0141-quarantine-a-research-registration-only-when-storyos-cannot-call-its-tools.md)). Drift quarantines the Registration for new calls, clears derived Exposure, and requires a new StoryOS-controlled mapping; untrusted descriptive provenance alone does not cause Drift, and name equality never carries authority across versions.
_Avoid_: Compatible runtime update, automatic permission inheritance, retryable tool error

**Tool Exposure**:
The disposable Project Scope-bound projection of a bound Tool for one caller and RunStep, computed from two orthogonal inputs: the Host-allowed caller routes and the current caller's initially-visible, deferred, or hidden discovery state. Exposure also depends on provider compatibility and current policy, but neither grants execution authority nor changes the Tool Registration.
_Avoid_: Tool Registration, project enablement, authorization

**ToolCall**:
An Operational Record for one requested invocation of an exact Tool Registration, including its caller route, validated arguments, resolved targets, Tool Effect Request, authorization state, execution lifecycle, and outcome. A ToolCall may produce Artifacts or other Operational Records but never inherits their lifecycle or authority. A call that fails its own validation (a name that the Exposure does not have, or arguments that do not fit the ToolSpec) is a `refused` ToolCall: it keeps the arguments text as the model sent it, it pins its Tool Registration only when the Exposure has the name, and its result gives the reason ([ADR 0091](../adr/0091-replace-the-typed-reply-form-with-host-tools-and-end-each-run-with-an-explicit-finish-call.md)).
_Avoid_: Tool result, Artifact, Approval, model message

**Tool Use**:
One line of the assistant panel for one `dispatched` or `settled` ToolCall of a Run that reads the manuscript or Agent Memory, loads a Skill, uses a web Tool, makes a Proposal (`propose_edit`), or records a Research Artifact (`submit_research`). It names the object of the call in product words, and when it is done it has the facts of its result, for example the title of a Chapter or the count of the matches, and never a result text ([ADR 0119](../adr/0119-show-each-tool-use-of-a-run-in-the-assistant-panel-while-it-works.md)).
_Avoid_: step, RunStep, Run Event, manuscript use

**Tool Result Continuation**:
The RunStep that a Run opens when each ToolCall of its durable function request Decision is resolved. Each resolved ToolCall is one Context Candidate ([ADR 0085](../adr/0085-reenter-each-settled-tool-result-through-context-assembly.md)). An ordinary candidate has the source class `tool_result` and the trust `data_only`. Its Context Source Version is the ToolCall identity. These outputs are different. The settled output of a `load_skill` call has the class and the trust `skill_instruction`. The settled output of a `read_skill_resource` call has the class and the trust `skill_resource`. The settled result of a manuscript or Agent Memory read or search has the trust `data_only` and the class that its ToolSpec gives, for example `manuscript_read_result`. A refused call of these Tools stays a `tool_result` item. The Context Source Version of a research result with captured Source Snapshots is the ordered list of its Snapshot identities. A research result with no Snapshot has the ToolCall identity as its version (S5-06, [#402](https://github.com/FrankQDWang/StoryOS/issues/402)). The request sends one function output for each call. The ToolCall identity and its original call identifier correlate it. Its text comes only from the stored ToolCall and its sources: the result, the fixed outcome sentence of a call with no usable result, or a Tool Result Stub after a compaction ([ADR 0093](../adr/0093-compact-a-run-more-than-one-time-keep-tool-results-as-stubs-and-keep-the-recent-author-messages.md)). A Skill output gives no permission and no creative authority. A delivery never starts a Tool exchange.
_Avoid_: Tool replay, second ToolCall, author message

**Run Finish Request**:
The ToolCall to the Host Tool `finish` with which the Agent says that the work of the AgentRun is complete. In a Run of the author, the text of the same response is the final answer, and the request has only the list of the used Memory Entries ([ADR 0174](../adr/0174-take-the-final-answer-from-the-text-of-the-response-that-ends-the-run.md)). In a Subrun, its argument `answer` is the final answer. A request that counts has an empty result, and the Run completes at its response with no other model request. A request in one response with a refused call does not count, and its result says that the Run continues. In a Run of the author, StoryOS refuses a request with no text when the Run has no accepted suggestion or research result from after the last Steering Input that it read. A text beside another function call does not end the Run. Two other ends exist: a complete response with a text that is not blank and no function call ends a Run of the author or a Subrun, and that text is the final answer, and the RunStep limit of a Run ends it ([ADR 0111](../adr/0111-end-a-run-at-the-response-with-the-finish-call-and-take-the-final-answer-from-its-argument.md)).
_Avoid_: Terminal Tool, stop call, Run Cancellation, final answer

**Tool Gateway**:
The sole StoryOS-owned authorization and execution boundary for every StoryOS-dispatched ToolCall, regardless of whether its caller is a model, generated program, MCP App, or host component. It resolves the Tool Registration, enforces the caller's exact Project Scope, derives effects, enforces grants and Approval, invokes the trusted implementation, validates output, and records the outcome; provider-hosted execution cannot claim this StoryOS-controlled guarantee.
_Avoid_: Tool Registry, provider runtime, direct adapter call

**Credential Reference**:
An opaque, non-authorizing, host-owned, Project Scope-bound reference to credential material in a deployment-specific secret backend, resolved only by the boundary that needs it. PostgreSQL may keep its backend identity, non-secret locator, generation, rebinding state, and use-binding metadata, but never the value or a value digest. The local Mac Worker resolves it from its typed settings, and later controlled-cloud deployments use a managed secret service through the same contract. Backups, logs, support material, and Project exports omit secret material, and an unresolved imported Reference stays Unbound until an authorized rebind. Models, MCP Apps, generated programs, Tool arguments, outputs, transcripts, and external servers cannot inspect, select, or transport credential material.
_Avoid_: API key field, encrypted database secret, secret-value digest, portable secret export, production environment variable

**Tool Effect Envelope**:
The versioned, host-owned upper bound on the composable effects a registered Tool may request, covering project reads, Artifact writes, Outbound Disclosure, and external reads or writes. Artifact writes distinguish creating an Artifact from appending an Artifact Revision. The Envelope can never include mutation of Authoritative State, and untrusted Tool or MCP annotations cannot expand it.
_Avoid_: Tool category, approval, model-declared effects

**Tool Effect Request**:
The exact effects StoryOS derives for one ToolCall from its registered Tool Effect Envelope, validated arguments, resolved targets, and trusted adapter rules. It must fit both the Envelope and the effective Capability Grant; the model may choose business arguments but its own effect labels never grant authority.
_Avoid_: Model self-classification, Tool Effect Envelope, actual outcome

**Tool Effect Outcome**:
The structured observation of which requested effects were not attempted, confirmed, partially confirmed, or remain unknown after a ToolCall attempt. It binds actual project reads, Artifact Revisions, Outbound Disclosures, external reads, and external writes to evidence; an uncertain external effect remains unknown and cannot be treated as an ordinary failure or automatically retried.
_Avoid_: Tool success flag, Tool Effect Request, inferred side effect

**ToolCall Cancellation**:
The immutable fence that `cancelAgentRun` writes on each dispatched ToolCall of the Run in the cancel transaction, before any local stop. The Worker can only drop its exchange, because the MCP transport has no remote abort. The fenced ToolCall settles `unknown` ([ADR 0086](../adr/0086-fence-an-interrupted-tool-call-and-classify-it-from-retained-records.md)); a result that arrives later is evidence only and makes the ToolCall `partial`, never its result.
_Avoid_: Tool abort, remote stop, retry, discarded late result

**External MCP Surface**:
The later StoryOS Server surface that exposes a bounded set of public operations as MCP tools to an external MCP host, ChatGPT first, for a User that the host authenticates. Each exposed operation is one tool read from the Operation Registry; the Server maps the host identity to the User at its boundary, and the Core sees no connector. ADR 0082 records the intent and the constraints; a later ADR owns the design, and no implementation exists.
_Avoid_: Plugin, ChatGPT app, Tool Exposure, MCP App, connector identity
