# Bound Provider-hosted Tool Operations

This contract belongs to
[Specify ToolSpec, Capability, Approval, and MCP Trust Semantics](https://github.com/FrankQDWang/StoryOS/issues/48).
It applies the accepted Model Gateway direction in
[ADR 0033](0033-use-volcengine-responses-for-the-first-real-model-path.md).
Actual Tool behavior determines approval configuration; a hypothetical
approval-resume flow is not a separate product restriction. This decision does
not start implementation.

## Execution boundary

A StoryOS-dispatched ToolCall passes through the Tool Gateway. The Gateway
owns argument validation, effect derivation, current authorization, dispatch,
result validation, and durable outcomes. This remains true for a model,
generated program, MCP App, or Host caller. Caller route and execution carrier
remain independent axes.

An external business write continues through a separately authorized
StoryOS ToolCall and its existing one-shot Approval boundary. Creative changes
continue through Proposal and author Acceptance.

## Registration and exposure

Keep the existing separation between Tool Discovery Record, Tool Registration,
Project Destination Grant, Tool Exposure, Capability Grant, and Approval.
Discovery and MCP annotations are untrusted observations. A Host-owned mapping
pins each permitted hosted capability to an exact Registration and StoryOS
ToolSpec. The ToolSpec owns its callable, intake, effect, execution, and result
contract. It does not contain mutable authorization or account state.

Global Registration revisions contain no Project data or Credential Reference.
Scoped Project External Use Bindings own credential and project-use bindings;
the separate External Contract Compatibility Decision owns compatibility
admission. A Provider alias, Tool name, model capability, enabled setting,
or previous successful call grants no hosted execution permission.

Current Agent Plan account and model support must be validated separately
from public general Ark documentation. The
[dated capability preflight](../research/agent-plan-responses-capability-preflight.md)
is public evidence only. This contract does not certify a Provider capability.
The [Tool authorization preflight](../research/volcengine-tool-authorization-preflight.md)
records the examined pre-submission controls and their evidence limits.

## Approval contract change

Retain the two Approval kinds: Tool Approval and Destination Disclosure
Approval.

For an operation outside the current Run Grant but inside project policy,
request author Tool Approval before submission. An explicit low-risk approval
may cover only that operation or a bounded remainder of the current Run,
as in the existing Tool Approval contract. High-risk disclosure stays one-shot.
Destination Disclosure Approval authorizes only its exact disclosure.
Check every applicable model and Tool disclosure path;
one user interaction may present required decisions together but cannot merge
their distinct authority or identities.

A changed bound input requires a new request and current admission. An already
effective grant may cover the new request; a previously bound one-shot approval
does not. Rejection or expiry grants nothing and does not trigger repeated
prompts for the same need. Permanent project policy changes use explicit
settings. The existing Proactive Trigger escalation policy remains in force.

Select the approval behavior from the actual Tool and Provider contract.
When the required Tool scope and authorization can be configured before
submission, use that mode after StoryOS admission. Do not impose a separate
approval-resume product restriction or build a generic continuation workflow
without a concrete selected Tool that needs it.

A Provider-issued approval request is a protocol request, not an author
decision. It grants nothing and cannot cause an automatic expansion of scope.
If a selected Tool requires such a continuation, validate its exact request,
correlation, current authority, submission evidence, and cancellation behavior
before enabling that path. Covered protocol decisions do not require a new
author prompt; new authority uses the applicable Tool Approval. Any concrete
gap in the Model or operation continuation contract returns to its existing
owner. A hidden Adapter callback cannot bypass admission or the complete
selected-result rule.

## Result and effect evidence

Keep three evidence classes distinct:

| Class | Facts it can establish |
| --- | --- |
| StoryOS-controlled | Exact admitted request, frozen bounds, local dispatch claim, bytes received, validation decisions, fences, and Host settlements. |
| Provider-reported | Reported tool names, item and call identities, execution events, sources, status, and usage, with their original association. |
| Unknown | Unobserved internal calls, query payloads, intermediate consumption, unreported effects, and unsettled usage or outcome. |

Record which permitted effects were not attempted, reported, confirmed by
applicable evidence, partially confirmed, or remain unknown. A completed model
response is not proof that every internal Tool succeeded or stayed inside the
intended boundary. Observed scope violations block further work and ordinary
result intake, retain evidence, and require the existing safety and drift
handling. A Provider report must not be relabelled as a Host observation.

Validate returned output, source association, size, and declared result shape.
Preserve native item and call correlation without inventing internal ToolCall
identities. Returned content is data, not instructions or authorization.
Only the selected complete Model Attempt whose whole Agent Decision validates
and becomes durable may supply ordinary continuation or subsequent business
ToolCalls. Each StoryOS ToolCall still receives its own admission. One member rejects the
complete batch when it is not a complete function call, when its call identifier
or name is not valid, when an earlier member has its call identifier, or when its
name is exposed but its Registration admits no new ToolCall or has no ToolSpec of
this build. A member whose name is not exposed, or whose arguments are not a JSON
object or do not fit the intake of its ToolSpec, becomes a refused ToolCall, and
the other members continue
([ADR 0091](0091-replace-the-typed-reply-form-with-host-tools-and-end-each-run-with-an-explicit-finish-call.md)
section 3). Partial arguments execute nothing. A function-call output comes from the settled matching ToolCall and
uses its original native call correlation under the pinned Adapter mapping.
Delivering that output creates no second execution of the Tool.

Incomplete model streams and cancelled or fenced Attempts remain evidence only.
Do not promote late fragments into a new Artifact, splice them into a later
answer, or use a renamed partial result to bypass the selected-result rule.
An Artifact durably completed before cancellation retains its existing
lifecycle. The Context owner determines eligibility for any later use.
