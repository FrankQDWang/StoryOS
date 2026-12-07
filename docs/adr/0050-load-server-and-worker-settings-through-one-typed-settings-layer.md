# Load Server and Worker Settings Through One Typed Settings Layer

The Server and the Worker read their configuration with hand-written `std::env::var` calls, and the macOS Keychain path of the model key asked for the login password at each rebuild and once held the Worker for 24,707 seconds. The `storyos-settings` crate loads only the `STORYOS_` variables that each binary declares through `figment` into typed settings, with each secret as a `secrecy::SecretString`, and only the Worker binary reads an env file itself, and only in a run with `STORYOS_MODEL_DESTINATION=volcengine_agent_plan` or an explicit `STORYOS_ENV_FILE` in its process environment, so a test, a verification command, or a fake-destination run cannot get the key or send a live request by accident. The Worker looks for the env file at `STORYOS_ENV_FILE`, then in the current checkout, then in the main checkout, because development runs in git worktrees that have no copy of the git-ignored `.env`.

## Considered options

- Keep the Keychain item with access for each application. Rejected, because each process of the user can then read the key.
- Sign the Worker with a fixed local code signing identity. Rejected, because it needs a certificate and a signing step.
- Export the key in the shell profile, or load `.env` into the process environment of each run. Rejected, because each agent shell, test process, and verification run then holds the key.

## Consequences

- Agents never read, print, or search `.env`.
- A process that can read the env file can read the key. This is acceptable for the personal deployment.
