# Own Release 1 Recovery Chain Outside the Runtime

Host-loss recovery of the author database belongs to a maintenance procedure outside the Server and the Worker. Production PostgreSQL is hosted ([ADR 0022](0022-prefer-widely-validated-hosted-infrastructure.md)), so StoryOS owns the recovery procedure and not the PGDATA, `archive_command`, or WAL files of the host.

## Considered options

- A StoryOS-owned WAL archive with a fifteen-minute recovery point. Rejected, because StoryOS does not own the database host.

## Consequences

- A Recovery Visibility Proof of a hosted recovery uses a restored copy that is not the live project, because an in-place restore is a disaster action, not a proof. The hosted recovery acceptance is open ([ADR 0104](0104-run-the-personal-instance-of-the-author-on-the-hosted-topology-with-a-proxy-password-the-model-key-on-the-server-and-a-frozen-baseline.md)).
