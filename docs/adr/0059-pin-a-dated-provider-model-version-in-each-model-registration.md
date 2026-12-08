# Pin a Dated Provider Model Version in Each Model Registration

On 2026-10-14, the Agent Plan route served the version `doubao-seed-2-1-pro-260915`, with a window of 1024K tokens, for the undated identifier `doubao-seed-2.1-pro`, which earlier served a version with a window of 256K tokens, and StoryOS did not see the change. When the provider publishes dated versions of a model, the provider model identifier of a Model Registration is a dated version identifier, and an undated name is an alias, as `latest` is. Thus a version change cannot change the window and the behavior without a visible new Registration.

## Considered options

- Compare the version that a response reports with the Registration, and fail on a difference. Not chosen: with a dated identifier, the route reported the same version in each response of the qualification.

## Consequences

- A later provider version is a new Registration that the author approves, and its profile gets new evidence before it qualifies.
- When the provider removes a dated version, the Registration refuses at the destination. Then the author approves a new Registration.
