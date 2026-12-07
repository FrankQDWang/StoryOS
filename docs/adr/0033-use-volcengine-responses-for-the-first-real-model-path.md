# Use Volcengine Responses for the First Real Model Path

On 2026-09-13 the author selected Volcengine Agent Plan Responses as the first real model path: the Provider holds ordinary session continuation and caching, and StoryOS keeps Authoritative State, Proposal review, the conversation records, and the durable recovery records. Each Project Conversation has its own Provider continuation chain, and only a complete response that the Host settled advances it, so that a Provider reference grants no authority, disclosure, budget, or eligibility, and a change of Provider keeps the StoryOS records and builds the eligible context again. Support for OpenAI Responses and Anthropic-format APIs is deferred.

## Consequences

- A cancelled, fenced, incomplete, or late result is evidence only. It cannot run a Tool, replace the answer of a successor, or enter the conversation context.
- An Artifact that became durable before a cancellation keeps its lifecycle.
- Each physical submission is its own Model Attempt with its own disclosure evidence. No hidden client retry, Provider model fallback, or output splicing occurs.
- A global Model Registration holds no Project data, no Credential Reference, and no account-specific admission.
