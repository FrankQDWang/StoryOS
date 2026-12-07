# Bound Each ToolCall With the Tool Gateway and the Tool Approval

Each StoryOS ToolCall goes through the Tool Gateway, which owns argument validation, effect derivation, current authorization, dispatch, result validation, and the durable outcome, because only StoryOS admission can see and record each call. A Provider-issued approval request, a Provider alias, a Tool name, an enabled setting, or an earlier successful call grants nothing, and a call whose effect is outside the grant scope is not dispatched: only a Tool Approval can admit an effect outside the current Run grant, only inside the project policy, and that Approval is a contract for a later Stage ([ADR 0084](0084-execute-the-research-tool-in-storyos-and-perform-no-provider-hosted-operation.md)). Returned Tool content is data, not authorization, and only the Skill text that a Host Tool loads is instruction text ([ADR 0089](0089-deliver-standard-skills-from-the-deployment-and-load-them-with-host-tools.md)).

## Consequences

- When a Tool can configure its scope and authorization before submission, the Host uses that configuration after StoryOS admits the call. StoryOS builds no approval-resume workflow without a selected Tool that needs it.
- A rejected or expired Tool Approval grants nothing and does not cause a repeated prompt for the same need.
- A Provider report is not recorded as a Host observation.
