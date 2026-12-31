//! The Admission, Receipt, Project lock, scope counter, and Command Idempotency Fence rows of the
//! sequence.

use crate::statement_cache::Client;
use storyos_application::{ProjectCommandEnvelope, ProjectCommandError, ProjectScope};

use super::{ActionDisposition, LockedProject, ReceiptHeads, ReceiptRefs, unavailable};

pub(super) struct ReceiptRecord {
    pub(super) result: &'static str,
    pub(super) payload: String,
    pub(super) command_kind: &'static str,
    pub(super) heads: ReceiptHeads,
    pub(super) refs: ReceiptRefs,
    pub(super) revision_ids: Vec<String>,
}

/// Inserts the Domain Receipt and its Admission settlement link.
pub(super) async fn insert_receipt(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    receipt: &ReceiptRecord,
    commit_ids: &[String],
) -> Result<String, ProjectCommandError> {
    let receipt_params: [&(dyn tokio_postgres::types::ToSql + Sync); 17] = [
        &envelope.project_scope.owner_user_id.as_ref(),
        &envelope.project_scope.project_id.as_ref(),
        &envelope.ids.receipt_id,
        &envelope.ids.author_command_admission_id,
        &envelope.ids.command_id,
        &envelope.command_binding.canonical_command_digest,
        &envelope.command_binding.idempotency_key,
        &receipt.result,
        &receipt.payload,
        &commit_ids,
        &receipt.command_kind,
        &receipt.heads.expected,
        &receipt.heads.prior,
        &receipt.heads.resulting,
        &receipt.refs.proposal_revision_ids,
        &receipt.revision_ids,
        &receipt.refs.condition_refs,
    ];
    let link_params: [&(dyn tokio_postgres::types::ToSql + Sync); 4] = [
        &envelope.project_scope.owner_user_id.as_ref(),
        &envelope.project_scope.project_id.as_ref(),
        &envelope.ids.author_command_admission_id,
        &envelope.ids.receipt_id,
    ];
    let (inserted_receipt, inserted_link) = tokio::join!(
        biased;
        client.query_one(
            "INSERT INTO storyos.domain_receipts
               (owner_user_id, project_id, receipt_id, author_command_admission_id,
                command_id, command_kind, command_digest, idempotency_key, producer_cause,
                expected_heads, prior_heads, resulting_heads, authoritative_revision_ids,
                proposal_revision_ids, authoritative_commit_ids, draft_artifact_refs,
                artifact_lifecycle_event_refs, condition_refs, result_kind, result_payload,
                created_at)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4::text::uuid,
                     $5::text::uuid, $11::text, $6, $7::text::uuid,
                     'author_command_admission', $12::text[]::uuid[], $13::text[]::uuid[],
                     $14::text[]::uuid[], $16::text[]::uuid[], $15::text[]::uuid[],
                     $10::text[]::uuid[], '{}'::text[], '{}'::text[], $17::text[], $8::text,
                     $9::text::jsonb, clock_timestamp())
          RETURNING to_char(created_at AT TIME ZONE 'UTC',
                            'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')",
            &receipt_params,
        ),
        client.execute(
            "INSERT INTO storyos.author_command_admission_settlements
               (owner_user_id, project_id, author_command_admission_id, settlement_kind, receipt_id)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid,
                     'receipt_settled', $4::text::uuid)",
            &link_params,
        ),
    );
    let receipt_created_at = inserted_receipt
        .map_err(unavailable)?
        .get::<_, String>(/*idx*/ 0);
    one_row(inserted_link, "the settlement of the Admission has no row")?;
    Ok(receipt_created_at)
}

/// Inserts the applied Activity record of the Receipt.
///
/// `activity` holds the command fields. The record adds `kind` and the profile fields.
pub(super) async fn insert_applied_activity(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    activity_kind: &'static str,
    position: u64,
    event_id: &str,
    activity: serde_json::Value,
    profile_fields: &[(&str, String)],
) -> Result<(), ProjectCommandError> {
    let serde_json::Value::Object(mut payload) = activity else {
        return Err(unavailable("the Activity payload is not an object"));
    };
    payload.insert("kind".to_owned(), activity_kind.into());
    for (key, value) in profile_fields {
        payload.insert((*key).to_owned(), value.as_str().into());
    }
    insert_activity_payload(
        client,
        &envelope.project_scope,
        &envelope.ids.receipt_id,
        "authoritative_applied",
        activity_kind,
        (position, event_id),
        serde_json::Value::Object(payload),
    )
    .await
}

/// Inserts one Activity payload of the Receipt with the Receipt result kind that it records, at the
/// position and with the event identity `(position, event_id)`.
pub(super) async fn insert_activity_payload(
    client: &Client,
    scope: &ProjectScope,
    receipt_id: &str,
    receipt_result_kind: &str,
    event_kind: &str,
    (position, event_id): (u64, &str),
    payload: serde_json::Value,
) -> Result<(), ProjectCommandError> {
    let inserted = client
        .execute(
            "INSERT INTO storyos.project_activity_event_payloads
               (owner_user_id, project_id, project_activity_position,
                project_activity_event_id, event_kind, receipt_id, receipt_result_kind,
                payload)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::numeric, $4::text::uuid,
                     $5::text, $6::text::uuid, $7, $8::text::jsonb)",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &position.to_string(),
                &event_id,
                &event_kind,
                &receipt_id,
                &receipt_result_kind,
                &payload.to_string(),
            ],
        )
        .await;
    one_row(inserted, "the Activity record has no row")
}

/// The last used numbers of the scope: Author Action, Authoritative Commit, and Project Activity.
#[derive(Clone, Copy, Default, Eq, PartialEq)]
pub(crate) struct CommitCounters {
    author_action_sequence: u64,
    authoritative_commit_sequence: u64,
    pub(crate) project_activity_position: u64,
}

impl CommitCounters {
    /// Takes the next Author Action Sequence position.
    pub(crate) fn next_action(&mut self) -> u64 {
        self.author_action_sequence += 1;
        self.author_action_sequence
    }

    /// Takes the next Authoritative Commit Sequence position.
    pub(crate) fn next_commit(&mut self) -> u64 {
        self.authoritative_commit_sequence += 1;
        self.authoritative_commit_sequence
    }

    /// Takes the next Project Activity position.
    pub(crate) fn next_activity(&mut self) -> u64 {
        self.project_activity_position += 1;
        self.project_activity_position
    }
}

/// Writes the numbers `taken` of one command, which it took from the counters `read` under their lock.
pub(super) async fn write_counters(
    client: &Client,
    scope: &ProjectScope,
    read: CommitCounters,
    taken: CommitCounters,
) -> Result<(), ProjectCommandError> {
    let written = client
        .execute(
            "INSERT INTO storyos.scope_counters AS counters
               (owner_user_id, project_id, author_action_sequence,
                authoritative_commit_sequence, project_activity_position)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::numeric, $4::text::numeric,
                     $5::text::numeric)
             ON CONFLICT (owner_user_id, project_id)
             DO UPDATE SET
               author_action_sequence = EXCLUDED.author_action_sequence,
               authoritative_commit_sequence = EXCLUDED.authoritative_commit_sequence,
               project_activity_position = EXCLUDED.project_activity_position
             WHERE (counters.author_action_sequence, counters.authoritative_commit_sequence,
                    counters.project_activity_position) =
                   ($6::text::numeric, $7::text::numeric, $8::text::numeric)",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &taken.author_action_sequence.to_string(),
                &taken.authoritative_commit_sequence.to_string(),
                &taken.project_activity_position.to_string(),
                &read.author_action_sequence.to_string(),
                &read.authoritative_commit_sequence.to_string(),
                &read.project_activity_position.to_string(),
            ],
        )
        .await;
    one_row(
        written,
        "the counters of the Project moved under their lock",
    )
}

/// The result of a write that changes one row. Another count is the fault `fault` of the store.
pub(crate) fn one_row(
    written: Result<u64, tokio_postgres::Error>,
    fault: &'static str,
) -> Result<(), ProjectCommandError> {
    match written.map_err(unavailable)? {
        1 => Ok(()),
        _ => Err(unavailable(fault)),
    }
}

fn commit_counters(row: &tokio_postgres::Row) -> Result<CommitCounters, ProjectCommandError> {
    let counter = |index: usize| row.get::<_, String>(index).parse().map_err(unavailable);
    Ok(CommitCounters {
        author_action_sequence: counter(/*index*/ 0)?,
        authoritative_commit_sequence: counter(/*index*/ 1)?,
        project_activity_position: counter(/*index*/ 2)?,
    })
}

/// Reads the last used numbers of the scope and locks them, so that a command knows its numbers
/// before `write_counters`, which goes with its writes.
pub(super) async fn read_counters(
    client: &Client,
    scope: &ProjectScope,
) -> Result<CommitCounters, ProjectCommandError> {
    let row = client
        .query_opt(
            "SELECT author_action_sequence::text, authoritative_commit_sequence::text,
                    project_activity_position::text
               FROM storyos.scope_counters
              WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                FOR UPDATE",
            &[&scope.owner_user_id.as_ref(), &scope.project_id.as_ref()],
        )
        .await
        .map_err(unavailable)?;
    row.map_or(Ok(CommitCounters::default()), |row| commit_counters(&row))
}

/// Inserts the Author Action of one `authoritative_applied` outcome. A Current Chapter change has
/// no Authoritative Commit.
pub(crate) async fn insert_author_action(
    client: &Client,
    scope: &ProjectScope,
    author_action_sequence: u64,
    disposition: &ActionDisposition,
    authoritative_commit_id: Option<&str>,
    receipt_id: &str,
) -> Result<(), ProjectCommandError> {
    let (disposition, source_sequence) = disposition.columns();
    let inserted = client
        .execute(
            "INSERT INTO storyos.author_action_entries
               (owner_user_id, project_id, author_action_sequence, disposition,
                compensated_source_sequence, authoritative_commit_id, receipt_id,
                receipt_result_kind)
             VALUES ($1::text::uuid, $2::text::uuid, $3::text::numeric, $4,
                     $5::text::numeric, $6::text::uuid, $7::text::uuid, 'authoritative_applied')",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &author_action_sequence.to_string(),
                &disposition,
                &source_sequence,
                &authoritative_commit_id,
                &receipt_id,
            ],
        )
        .await;
    one_row(inserted, "the Author Action has no row")
}

/// The read of the Project row before a command loads its own facts.
#[derive(Clone, Copy)]
pub(super) enum ProjectRead {
    /// The read locks the row `FOR UPDATE`.
    Locked,
    /// The read takes no lock, for a direct editor action. The insert of its key row holds a key
    /// share of the Project.
    Unlocked,
}

pub(super) async fn read_project(
    client: &Client,
    envelope: &ProjectCommandEnvelope,
    read: ProjectRead,
) -> Result<LockedProject, ProjectCommandError> {
    let lock = match read {
        ProjectRead::Locked => "FOR UPDATE",
        ProjectRead::Unlocked => "",
    };
    let row = client
        .query_opt(
            &format!(
                "SELECT tree_revision::text, current_chapter_id::text, paragraph_first_line
                   FROM storyos.projects
                  WHERE owner_user_id = $1::text::uuid AND project_id = $2::text::uuid
                  {lock}"
            ),
            &[
                &envelope.project_scope.owner_user_id.as_ref(),
                &envelope.project_scope.project_id.as_ref(),
            ],
        )
        .await
        .map_err(unavailable)?
        .ok_or(ProjectCommandError::MissingProject)?;
    Ok(LockedProject {
        tree_revision: row
            .get::<_, String>(/*idx*/ 0)
            .parse()
            .map_err(unavailable)?,
        current_chapter_id: row.get(/*idx*/ 1),
        paragraph_first_line: crate::manuscript_block::first_line_from_text(row.get(/*idx*/ 2))
            .ok_or_else(|| unavailable("unknown paragraph_first_line of a Project"))?,
    })
}
