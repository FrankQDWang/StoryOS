//! The place of a new Run of the author in its Conversation (ADR 0137, ADR 0138): the admission
//! of the place, and the request of the first version of a turn that a version sends again.

use storyos_application::{CreateAgentRunError, ProjectCommandError, ProjectScope, RunPlace};
use storyos_core::ConversationAdmission;

use crate::statement_cache::Client;

use crate::command_sequence::unavailable;

/// The admission of the Conversation of a new Run and of its place.
///
/// - The named Run of `place` is a Run of the author in the named Conversation.
/// - An existing Conversation with a live Run is busy. The named Run is then live, or it is
///   settled with a live Run after it.
/// - In an existing Conversation, no Run comes after the named Run: no Run names it as the Run
///   before it, and no row of before migration 0016 comes after a named row of before 0016.
/// - The order of `run_id` in a Conversation is the order of admission (ADR 0137). When a Run of
///   the Conversation or the named Run has a `run_id` that is not below the new `run_id`, the
///   Conversation is busy too, and the author sends the message again with a new Run identity.
///   The first version of a turn and the Run before it are Runs of the Conversation, or the named
///   Run, so no insert gets to the checks of migration 0016.
///
/// The admission holds the lock of the Project, so no other admission comes between.
pub(super) async fn place_admission(
    client: &Client,
    scope: &ProjectScope,
    conversation_id: Option<&str>,
    run_id: &str,
    place: &RunPlace,
) -> Result<ConversationAdmission, ProjectCommandError> {
    let (_, named) = crate::agent_run_path::place_params(place);
    let row = client
        .query_one(
            "SELECT EXISTS (
                      SELECT 1 FROM storyos.project_conversations AS conversation
                       WHERE conversation.owner_user_id = $1::text::uuid
                         AND conversation.project_id = $2::text::uuid
                         AND conversation.conversation_id = $3::text::uuid),
                    EXISTS (
                      SELECT 1 FROM storyos.agent_runs AS run
                       WHERE (run.owner_user_id, run.project_id, run.conversation_id) =
                             ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                         AND run.status IN ('queued', 'claimed', 'waiting', 'paused')),
                    NOT EXISTS (
                      SELECT 1 FROM storyos.agent_runs AS later
                       WHERE (later.owner_user_id, later.project_id, later.conversation_id) =
                             ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                         AND later.run_id >= $4::text::uuid)
                    AND ($5::text IS NULL OR $5::text::uuid < $4::text::uuid),
                    $5::text IS NULL OR EXISTS (
                      SELECT 1 FROM storyos.agent_runs AS named
                       WHERE (named.owner_user_id, named.project_id, named.run_id) =
                             ($1::text::uuid, $2::text::uuid, $5::text::uuid)
                         AND named.run_kind = 'author'
                         AND ($3::text IS NULL OR named.conversation_id = $3::text::uuid)),
                    EXISTS (
                      SELECT 1 FROM storyos.agent_runs AS later
                       WHERE (later.owner_user_id, later.project_id, later.predecessor_run_id) =
                             ($1::text::uuid, $2::text::uuid, $5::text::uuid))
                    OR EXISTS (
                      SELECT 1 FROM storyos.agent_runs AS named
                        JOIN storyos.agent_runs AS later
                          ON (later.owner_user_id, later.project_id, later.conversation_id) =
                             (named.owner_user_id, named.project_id, named.conversation_id)
                         AND later.predecessor_run_id IS NULL
                         AND later.version_of_run_id IS NULL
                         AND later.run_id > named.run_id
                       WHERE (named.owner_user_id, named.project_id, named.run_id) =
                             ($1::text::uuid, $2::text::uuid, $5::text::uuid)
                         AND named.predecessor_run_id IS NULL
                         AND named.version_of_run_id IS NULL)",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &conversation_id,
                &run_id,
                &named,
            ],
        )
        .await
        .map_err(unavailable)?;
    let (exists, live, ordered, inside, followed): (bool, bool, bool, bool, bool) = (
        row.get(/*idx*/ 0),
        row.get(/*idx*/ 1),
        row.get(/*idx*/ 2),
        row.get(/*idx*/ 3),
        row.get(/*idx*/ 4),
    );
    Ok(match (conversation_id, exists) {
        (Some(_), false) => ConversationAdmission::ExistingMissing,
        _ if !inside => ConversationAdmission::NamedRunOutside,
        _ if live => ConversationAdmission::ExistingBusy,
        (Some(_), _) if followed => ConversationAdmission::NamedRunFollowed,
        (None, _) if ordered => ConversationAdmission::New,
        (Some(_), true) if ordered => ConversationAdmission::ExistingIdle,
        _ => ConversationAdmission::ExistingBusy,
    })
}

/// The request of the first version of the turn of a Run, which a version of that turn sends
/// again (ADR 0138).
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TurnRequest {
    /// The Project has no such Conversation.
    ConversationMissing,
    /// The Run is not a Run of the author in the Conversation.
    RunOutside,
    /// The stored command payload of the admission of the first version of the turn.
    Payload(String),
}

/// Reads the request of the first version of the turn of `run_id` in `conversation_id`. The
/// admission of a Run and its command payload do not change, so the read does not hold the lock
/// of the Project. The admission of the version checks the place again under the lock.
pub(super) async fn turn_request(
    client: &Client,
    scope: &ProjectScope,
    conversation_id: &str,
    run_id: &str,
) -> Result<TurnRequest, CreateAgentRunError> {
    let row = client
        .query_one(
            "SELECT EXISTS (
                      SELECT 1 FROM storyos.project_conversations AS conversation
                       WHERE (conversation.owner_user_id, conversation.project_id,
                              conversation.conversation_id) =
                             ($1::text::uuid, $2::text::uuid, $3::text::uuid)),
                    (SELECT admission.command_payload::text
                       FROM storyos.agent_runs AS named
                       JOIN storyos.agent_runs AS first
                         ON (first.owner_user_id, first.project_id, first.run_id) =
                            (named.owner_user_id, named.project_id,
                             COALESCE(named.version_of_run_id, named.run_id))
                       JOIN storyos.domain_receipts AS receipt
                         ON (receipt.owner_user_id, receipt.project_id, receipt.receipt_id) =
                            (first.owner_user_id, first.project_id, first.receipt_id)
                       JOIN storyos.author_command_admissions AS admission
                         ON (admission.owner_user_id, admission.project_id,
                             admission.author_command_admission_id) =
                            (receipt.owner_user_id, receipt.project_id,
                             receipt.author_command_admission_id)
                      WHERE (named.owner_user_id, named.project_id, named.run_id) =
                            ($1::text::uuid, $2::text::uuid, $4::text::uuid)
                        AND named.run_kind = 'author'
                        AND named.conversation_id = $3::text::uuid)",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &conversation_id,
                &run_id,
            ],
        )
        .await
        .map_err(|error| CreateAgentRunError::Unavailable(Box::new(error)))?;
    Ok(
        match (row.get::<_, bool>(0), row.get::<_, Option<String>>(1)) {
            (false, _) => TurnRequest::ConversationMissing,
            (true, None) => TurnRequest::RunOutside,
            (true, Some(payload)) => TurnRequest::Payload(payload),
        },
    )
}
