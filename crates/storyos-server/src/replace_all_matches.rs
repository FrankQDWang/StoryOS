use storyos_application::{
    EditorSessionId, NothingReplaced, ProjectCommandError, ReplaceAllMatchesInput,
};
use storyos_core::{ReplaceAllMatchesRefusal, TransitionOutcome};

use super::command_admission::{
    BodyValidation, ProjectCommandRoute, ReceiptAuthority, SettledReceipt, TargetValidation, admit,
    controlled_project,
};
use super::contract_reason::contract_reason;
use super::replacement_suggestion::replacement_source;
use super::*;

const REPLACE_ALL_MATCHES: ProjectCommandRoute = ProjectCommandRoute {
    display_name: "Replace All Matches",
    command_kind: contracts::CommandKind::ReplaceAllMatches,
    method: contracts::REPLACE_ALL_MATCHES_METHOD,
    path: contracts::REPLACE_ALL_MATCHES_PATH,
    schema_id: contracts::REPLACE_ALL_MATCHES_REQUEST_SCHEMA_ID,
    digest_profile: contracts::REPLACE_ALL_MATCHES_DIGEST_PROFILE,
    body_validation: BodyValidation::AfterRevisionCheck,
    target_validation: TargetValidation::BeforeContentType,
};

pub(super) async fn replace_all_matches(
    State(state): State<Arc<ServerState>>,
    Path(project_id): Path<String>,
    request: Request,
) -> Result<Json<contracts::ReplaceAllMatchesResponse>, ApiError> {
    let admitted = admit(
        &state,
        &project_id,
        &[],
        request,
        &REPLACE_ALL_MATCHES,
        |body: &contracts::ReplaceAllMatchesRequest| {
            let input = &body.replace_all_matches_input;
            valid_uuid(&input.editor_session_id)?;
            Ok(ReplaceAllMatchesInput {
                editor_session_id: EditorSessionId::new(input.editor_session_id.clone()),
                source: replacement_source(input.source.clone())?,
            })
        },
    )
    .await?;
    let settlement = admitted
        .store
        .replace_all_matches(&admitted.envelope, &admitted.input)
        .await
        .map_err(|error| REPLACE_ALL_MATCHES.problem(error))?;
    admitted.hold_first_acknowledgement().await;
    let mut authority = None;
    let mut prior_heads = Vec::new();
    let mut resulting_heads = Vec::new();
    let result = settlement.outcome.receipt_result();
    let effect = match settlement.outcome {
        TransitionOutcome::Applied(applied) => {
            let mut commit_ids = Vec::with_capacity(applied.commits.len());
            for commit in applied.commits {
                commit_ids.push(commit.authoritative_commit_id);
                prior_heads.push(commit.prior_revision_id);
                resulting_heads.push(commit.revision_id);
            }
            authority = Some(ReceiptAuthority {
                authoritative_commit_ids: commit_ids,
                author_action_sequence: applied.author_action_sequence,
            });
            contracts::ReplaceAllMatchesEffect::AuthoritativeApplied {
                replaced_count: applied.effect.replaced_count.to_string(),
                kept_block_ids: applied.effect.kept_block_ids,
                author_action_sequence: applied.author_action_sequence.to_string(),
                project_activity_position: applied.project_activity_position.to_string(),
            }
        }
        TransitionOutcome::NoEffect(reason) => contracts::ReplaceAllMatchesEffect::NoEffect {
            reason: contract_reason(&reason)?,
            kept_block_ids: (settlement.zero_authority_effect)
                .map(|nothing| nothing.kept_block_ids)
                .unwrap_or_default(),
        },
        TransitionOutcome::Conflicted(reason) => match reason {},
        TransitionOutcome::Refused(reason) => contracts::ReplaceAllMatchesEffect::Refused {
            reason: contract_reason(&reason)?,
            chapter_id: match reason {
                ReplaceAllMatchesRefusal::SuggestionClosed => None,
                ReplaceAllMatchesRefusal::ChapterTooLarge => Some(
                    too_large_chapter(settlement.zero_authority_effect)
                        .map_err(|error| REPLACE_ALL_MATCHES.problem(error))?,
                ),
            },
        },
    };
    let ack = admitted.acknowledgement(
        &REPLACE_ALL_MATCHES,
        contracts::DomainReceiptCommandKind::ReplaceAllMatches,
        SettledReceipt {
            ids: settlement.ids,
            receipt_created_at: settlement.receipt_created_at,
            result,
            authority,
            heads: Vec::new(),
        },
    );
    Ok(Json(contracts::ReplaceAllMatchesResponse {
        schema_id: contracts::REPLACE_ALL_MATCHES_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: ack.correlation_id,
        project_scope: ack.project_scope,
        command_id: ack.command_id,
        author_command_admission_id: ack.author_command_admission_id,
        // Each changed Chapter has one new Revision, which is its new Head.
        receipt: contracts::DomainReceipt {
            prior_heads,
            authoritative_revision_ids: resulting_heads.clone(),
            resulting_heads,
            ..ack.receipt
        },
        project: controlled_project(settlement.response),
        effect,
        editor_session_state: (settlement.editor_session)
            .map(|session| super::editor_session::session_state(*session)),
    }))
}

/// The Chapter that a refusal names. A stored refusal with no Chapter is a fault of the store.
fn too_large_chapter(nothing: Option<NothingReplaced>) -> Result<String, ProjectCommandError> {
    nothing
        .and_then(|nothing| nothing.too_large_chapter_id)
        .ok_or_else(|| ProjectCommandError::Unavailable("the refusal has no Chapter".into()))
}

#[cfg(test)]
#[path = "replace_all_matches_tests.rs"]
mod tests;
