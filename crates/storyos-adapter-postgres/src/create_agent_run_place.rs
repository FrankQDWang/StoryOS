//! The place of a new Run of the author in its Conversation (ADR 0137, ADR 0138): the admission
//! of the place, the request of the first version of a turn that a version sends again
//! (`read_turn_request`), and the Working Target of a version with no text at its admission
//! (`working_target_unavailable`).

use storyos_application::{
    CreateAgentRunError, ProjectAssistanceRecord, ProjectCommandError, ProjectScope, RunPlace,
};
use storyos_core::{
    AUTHOR_RESULT_OPERATIONS, AssistanceAdmission, AssistanceAvailability, ConversationAdmission,
    ToolOperation,
};

use crate::update_project_assistance::read_assistance_record;

use crate::statement_cache::Client;

use crate::command_sequence::unavailable;
use crate::listed_chapters::WorkingChapters;

/// The admission query of `place_admission`. The parameters are the owner, the Project, the named
/// Conversation (`NULL` for a new one), the new `run_id`, the named Run (`NULL` for none), and the
/// names of `AUTHOR_RESULT_OPERATIONS`.
pub(crate) const PLACE_ADMISSION_SQL: &str = concat!(
    "SELECT $3::text IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM storyos.project_conversations AS conversation
           WHERE conversation.owner_user_id = $1::text::uuid
             AND conversation.project_id = $2::text::uuid
             AND conversation.conversation_id = $3::text::uuid),
        $5::text IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM storyos.agent_runs AS named
           WHERE (named.owner_user_id, named.project_id, named.run_id) =
                 ($1::text::uuid, $2::text::uuid, $5::text::uuid)
             AND named.run_kind = 'author'
             AND ($3::text IS NULL OR named.conversation_id = $3::text::uuid)),
        CASE WHEN $3::text IS NULL AND $5::text IS NOT NULL THEN EXISTS (
          SELECT 1 FROM storyos.agent_runs AS named
           WHERE (named.owner_user_id, named.project_id, named.run_id) =
                 ($1::text::uuid, $2::text::uuid, $5::text::uuid)
             AND named.run_kind = 'author'
             AND NOT EXISTS (",
    crate::agent_run_final_answer::turn_answer_rows!("named", "$6::text[]"),
    "))
        ELSE false END,
        $5::text IS NOT NULL AND EXISTS ",
    crate::agent_run_path::next_conversation_run!(
        "$1::text::uuid",
        "$2::text::uuid",
        "$3::text::uuid",
        "$5::text::uuid"
    ),
    ",
        EXISTS (
          SELECT 1 FROM storyos.agent_runs AS run
           WHERE (run.owner_user_id, run.project_id, run.conversation_id) =
                 ($1::text::uuid, $2::text::uuid, $3::text::uuid)
             AND ",
    crate::agent_run_path::live_run!("run"),
    ")
        OR EXISTS (
          SELECT 1 FROM storyos.agent_runs AS later
           WHERE (later.owner_user_id, later.project_id, later.conversation_id) =
                 ($1::text::uuid, $2::text::uuid, $3::text::uuid)
             AND later.run_id >= $4::text::uuid)
        OR $5::text::uuid >= $4::text::uuid"
);

/// The facts of the Conversation of a new Run and of its place. Each fact is read apart from the
/// others, and Core gives the order of the refusals.
///
/// - `missing`: the named Conversation does not exist.
/// - `named_run_outside`: the named Run of `place` is not a Run of the author in the named
///   Conversation (in any Conversation for a new one).
/// - `branch`: the new Run is the first Run of a new Conversation after a named Run (ADR 0140).
/// - `named_run_unfinished`: the named Run is a Run of the author with no answer for an earlier
///   turn (`turn_answer_rows`): it is not completed, or it completed with no answer text and no
///   accepted result (ADR 0140). Only a branch reads this fact, so the
///   query reads the final answer only for a branch and gives `false` for each other place.
/// - `named_run_followed`: a Run of the named Conversation comes after the named Run
///   (`next_conversation_run`). A branch at the named Run is in another Conversation, so it does
///   not count.
/// - `busy`: a Run of the Conversation is live, or the order of `run_id` refuses the new Run. The
///   order of `run_id` in a Conversation is the order of admission (ADR 0137): when a Run of the
///   Conversation or the named Run has a `run_id` that is not below the new `run_id`, the author
///   sends the message again with a new Run identity. The first version of the turn of the named
///   Run is the named Run or a Run before it in its Conversation, and the Run before the named
///   Run has a smaller `run_id`, so no insert gets to the checks of migration 0016.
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
            PLACE_ADMISSION_SQL,
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &conversation_id,
                &run_id,
                &named,
                &AUTHOR_RESULT_OPERATIONS
                    .map(ToolOperation::function_name)
                    .as_slice(),
            ],
        )
        .await
        .map_err(unavailable)?;
    Ok(ConversationAdmission {
        branch: conversation_id.is_none() && named.is_some(),
        missing: row.get(/*idx*/ 0),
        named_run_outside: row.get(/*idx*/ 1),
        named_run_unfinished: row.get(/*idx*/ 2),
        named_run_followed: row.get(/*idx*/ 3),
        busy: row.get::<_, Option<bool>>(/*idx*/ 4) == Some(true),
    })
}

/// The answer to a version of the turn of a Run (ADR 0138).
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TurnRequest {
    /// The first refusal of the facts (`refuse_unread_turn`): the named Conversation is missing,
    /// or the named Run is not a Run of the author in it.
    Refused(storyos_core::CreateAgentRunRefusal),
    /// The stored command payload of the admission of the first version of the turn.
    Payload(String),
}

/// The read of the request of the first version of a turn.
enum TurnRead {
    /// No payload, for this reason.
    Unread(storyos_core::UnreadTurn),
    Payload(String),
}

/// Reads the request of the first version of the turn of `run_id` in `conversation_id`. The
/// admission of a Run and its command payload do not change, so the read does not hold the lock
/// of the Project. The admission of the version checks the place again under the lock.
async fn turn_request(
    client: &Client,
    scope: &ProjectScope,
    conversation_id: &str,
    run_id: &str,
) -> Result<TurnRead, CreateAgentRunError> {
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
            (false, _) => TurnRead::Unread(storyos_core::UnreadTurn::ConversationMissing),
            (true, None) => TurnRead::Unread(storyos_core::UnreadTurn::RunOutside),
            (true, Some(payload)) => TurnRead::Payload(payload),
        },
    )
}

/// Whether the Working Target of a new Run has a reference or a passage with no text at its
/// admission: a reference with no selected text that is not a removal, or a passage whose base
/// revision is not the head of its Chapter. It is the resolution of the assembly of the Working
/// Target, which then blocks the context of the Run (`WorkingTargetRevisionUnavailable`).
pub(super) async fn working_target_unavailable(
    client: &Client,
    scope: &ProjectScope,
    working: &WorkingChapters,
    references: Option<&[storyos_core::SelectionReference]>,
    passages: Option<&[storyos_core::PassageContextTarget]>,
) -> Result<bool, CreateAgentRunError> {
    if let Some(references) = references {
        let resolution =
            crate::selection_references::resolve(client, scope, working, references, &mut vec![])
                .await?;
        if storyos_core::selection_references_unavailable(
            &resolution.admitted,
            &resolution.removals,
        ) {
            return Ok(true);
        }
    }
    Ok((passages.unwrap_or_default().iter())
        .any(|target| crate::passage_collection::available_chapter(working, target).is_none()))
}

/// The assistance of the Project for a new Run: unavailable when the author turned it off, or
/// when the deployment has no model destination.
pub(super) fn assistance_admission(
    record: Option<&ProjectAssistanceRecord>,
    destination: Option<&storyos_core::DeploymentDestination>,
) -> AssistanceAdmission {
    match (record, destination) {
        (Some(record), _) if record.availability == AssistanceAvailability::Unavailable => {
            AssistanceAdmission::Unavailable
        }
        (_, None) => AssistanceAdmission::Unavailable,
        (_, Some(_)) => AssistanceAdmission::Available,
    }
}

impl crate::PostgresProjectReader {
    /// The request of the first version of the turn of a Run in its Conversation, which a
    /// version of the turn sends again (ADR 0138). `destination` is the model destination of the
    /// deployment.
    pub async fn read_turn_request(
        &self,
        scope: &ProjectScope,
        conversation_id: &str,
        run_id: &str,
        destination: Option<&storyos_core::DeploymentDestination>,
    ) -> Result<TurnRequest, CreateAgentRunError> {
        let client = self.begin_agent_run_read(scope).await?;
        let result = async {
            Ok(
                match turn_request(&client, scope, conversation_id, run_id).await? {
                    TurnRead::Payload(payload) => TurnRequest::Payload(payload),
                    TurnRead::Unread(unread) => {
                        let record = read_assistance_record(&*client, scope)
                            .await
                            .map_err(|error| CreateAgentRunError::Unavailable(Box::new(error)))?;
                        TurnRequest::Refused(storyos_core::refuse_unread_turn(
                            assistance_admission(record.as_ref(), destination),
                            unread,
                        ))
                    }
                },
            )
        }
        .await;
        super::end_agent_run_read(&client, result).await
    }
}
