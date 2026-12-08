-- No command writes these tables (ADR 0098). The runtime role only reads them for the Project Export Archive.

SET LOCAL ROLE storyos_owner;

REVOKE INSERT ON TABLE
    storyos.proposal_replans,
    storyos.proposal_withdrawal_reopenings,
    storyos.proposal_operation_reopenings
FROM storyos_runtime;
