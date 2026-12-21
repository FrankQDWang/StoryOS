# Keep Only the Current Model Registrations and Request Mapping in the Code

Each change of a request mapping or a capability profile added a Model Registration, and the code kept 23 Model Registrations, 4 Host Tool Registrations, and 9 request mappings of the Agent Plan adapter, although no database held a stored Run that named an earlier one (ADR 0079). The code keeps only the Model Registrations that a deployment binds, the probe fixture of ADR 0049, and the current Embedding, research, and Host Tool Registrations, and the Agent Plan adapter has one request mapping, so a Run that pinned a removed revision refuses before dispatch. An earlier Registration serves only a stored Run that names it, and each later change of the adapter had to keep about eight earlier request forms the same.

## Considered options

- Remove the probe path with the pending Registrations. Rejected: a later provider version needs the probe before its function calling qualifies (ADR 0049).
- Select the probe fixture with a Cargo feature or a test-only list. Rejected: the test build and the product build then resolve different lists, and a `#[cfg(test)]` item of `storyos-core` is not visible to the tests of the PostgreSQL adapter.

## Consequences

- A superseded Registration and its mapping branch stay in the code while a stored Run can name it, and when a database holds data, a new Registration does not remove the earlier one. A later ticket removes it after a check shows that no stored Run that can continue names it, and the ticket records that check. ADR 0110, ADR 0111, ADR 0131, [ADR 0142](0142-end-a-run-at-a-text-with-no-function-call-and-keep-internal-names-out-of-the-answer.md), and [ADR 0144](0144-let-the-model-write-a-work-note-in-each-tool-call-of-a-run-of-the-author.md) are recorded exceptions: they removed the earlier Registrations in the same change, and their installations did the check before the upgrade. After such an upgrade, a Project stays bound to the removed Registration until its next Run of the author. The start of a background Run on that binding is refused with no Run, and that Run of the author makes the background work of the Project due again (issue 2522). [ADR 0141](0141-quarantine-a-research-registration-only-when-storyos-cannot-call-its-tools.md) is a recorded exception for the quarantined research Registration.
