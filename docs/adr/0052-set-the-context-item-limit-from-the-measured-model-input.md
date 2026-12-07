# Set the Context Item Limit From the Measured Model Input

A Context item limit of 10,000 tokens refused a long Chapter before dispatch, and the qualification bounds of 8192 output tokens and 180 seconds could not rewrite one. On 2026-10-12 the Agent Plan route accepted 128,186 input tokens, and ordinary Chinese prose used at most 0.92 Provider tokens for each Unicode scalar, so after an output reserve of 32,768 tokens three large items (the author message, the Working Target, and the target blocks) fit at approximately 34,000 scalars each. One model-visible Context item can thus have 32,000 tokens under the Token Counting Profile, and the request bounds `agent_plan_request_v2` give 32,768 output tokens and a timeout of 600 seconds, which a reply reaches after the token bound at the measured output rate.

## Considered options

- A limit of 48,000 tokens. Rejected, because only two large items then fit in the measured input.
- 49,152 output tokens with 600 seconds. Rejected, because the timeout then comes before the token bound, and a timeout after dispatch gives `outcome_unknown`.
- New values for `agent_plan_request_v1`. Rejected, because the qualification records would then state bounds that they did not use.

## Consequences

- A text of mostly emoji or rare CJK scalars can need up to approximately 4 Provider tokens for each counted token. Such a request can exceed the window of the route, and the route then refuses it after dispatch.
