# Admit an Author-Authorized Runtime Qualification

A qualified Model Capability Profile needs evidence from admitted requests on the exact route and model, but Create admission refused each request on a pending profile, and a raw probe outside the Model Gateway leaves no admission or disclosure evidence. While a profile or one of its Tool entries is pending, the deployment setting `STORYOS_MODEL_QUALIFICATION_AUTHORIZATION` links an author authorization, the External Contract Compatibility Decision of the Project records `qualification_authorized`, and Create admission dispatches the requests through the normal AgentRun and Model Gateway path. The authorization stays out of the global Model Registration and profile, because it is account-specific.

## Consequences

- A function calling probe is a Create request with constant text and no Project content, and its response makes no Agent Decision.
- The `tool_choice` probe of 2026-11-12 (#1452) and the embedding probe of 2026-11-16 sent requests outside the Model Gateway as approved exceptions. They permit no later request of this kind.
