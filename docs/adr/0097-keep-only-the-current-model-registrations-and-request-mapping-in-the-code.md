# Keep Only the Current Model Registrations and Request Mapping in the Code

Each change of a request mapping added a Model Registration, and the code kept 23 of them with 9 mappings, although no database held a Run that named an earlier one. Each later change had to keep all these forms. The code now keeps only the Registrations that a deployment binds, the probe fixture of ADR 0049, and one request mapping of the Agent Plan route. A Run that pinned a removed revision refuses before dispatch.

## Considered options

- Remove the probe path too. Rejected: a later provider version needs the probe before its function calling qualifies (ADR 0049).
- Select the probe fixture with a Cargo feature. Rejected: the test build and the product build then have different lists.

## Consequences

- A superseded Registration stays in the code while a stored Run that can continue names it. A change can remove it at once only when the installation first checks, with a read, that no Run on the instance is queued, paused, or working.
- After such an upgrade, a Project stays bound to the removed Registration until its next Run of the author, and its background work waits until then.
