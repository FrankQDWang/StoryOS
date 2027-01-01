//! The routes of a replacement that the assistant suggests (ADR 0170).

use axum::body::to_bytes;
use storyos_application::{
    ChooseReplacementPlaceInput, RefuseReplacementInput, ReplacementSource, ShownPlace, ShownReason,
};
use storyos_core::{
    PlaceSide, ReplacementCardState, ReplacementPair, SearchChoice, TransitionOutcome,
    is_sha256_digest, replacement_texts_are_valid,
};

use super::command_admission::{
    BodyValidation, ProjectCommandRoute, ReceiptAuthority, SettledReceipt, TargetValidation, admit,
    controlled_project,
};
use super::contract_reason::contract_reason;
use super::request_checks::validate_json_content_type;
use super::*;

const REFUSE_REPLACEMENT: ProjectCommandRoute = ProjectCommandRoute {
    display_name: "Refuse Replacement",
    command_kind: contracts::CommandKind::RefuseReplacement,
    method: contracts::REFUSE_REPLACEMENT_METHOD,
    path: contracts::REFUSE_REPLACEMENT_PATH,
    schema_id: contracts::REFUSE_REPLACEMENT_REQUEST_SCHEMA_ID,
    digest_profile: contracts::REFUSE_REPLACEMENT_DIGEST_PROFILE,
    body_validation: BodyValidation::AfterRevisionCheck,
    target_validation: TargetValidation::BeforeContentType,
};

const CHOOSE_REPLACEMENT_PLACE: ProjectCommandRoute = ProjectCommandRoute {
    display_name: "Choose Replacement Place",
    command_kind: contracts::CommandKind::ChooseReplacementPlace,
    method: contracts::CHOOSE_REPLACEMENT_PLACE_METHOD,
    path: contracts::CHOOSE_REPLACEMENT_PLACE_PATH,
    schema_id: contracts::CHOOSE_REPLACEMENT_PLACE_REQUEST_SCHEMA_ID,
    digest_profile: contracts::CHOOSE_REPLACEMENT_PLACE_DIGEST_PROFILE,
    body_validation: BodyValidation::AfterRevisionCheck,
    target_validation: TargetValidation::BeforeContentType,
};

pub(super) async fn refuse_replacement(
    State(state): State<Arc<ServerState>>,
    Path((project_id, tool_call_id)): Path<(String, String)>,
    request: Request,
) -> Result<Json<contracts::RefuseReplacementResponse>, ApiError> {
    let admitted = admit(
        &state,
        &project_id,
        &[&tool_call_id],
        request,
        &REFUSE_REPLACEMENT,
        |_: &contracts::RefuseReplacementRequest| {
            Ok(RefuseReplacementInput {
                tool_call_id: tool_call_id.clone(),
            })
        },
    )
    .await?;
    let settlement = admitted
        .store
        .refuse_replacement(&admitted.envelope, &admitted.input)
        .await
        .map_err(|error| REFUSE_REPLACEMENT.problem(error))?;
    admitted.hold_first_acknowledgement().await;
    let result = settlement.outcome.receipt_result();
    let mut authority = None;
    let effect = match settlement.outcome {
        TransitionOutcome::Applied(applied) => {
            authority = Some(ReceiptAuthority {
                authoritative_commit_ids: Vec::new(),
                author_action_sequence: applied.author_action_sequence,
            });
            contracts::RefuseReplacementEffect::AuthoritativeApplied {
                author_action_sequence: applied.author_action_sequence.to_string(),
            }
        }
        TransitionOutcome::NoEffect(reason) | TransitionOutcome::Conflicted(reason) => {
            match reason {}
        }
        TransitionOutcome::Refused(reason) => contracts::RefuseReplacementEffect::Refused {
            reason: contract_reason(&reason)?,
        },
    };
    let ack = admitted.acknowledgement(
        &REFUSE_REPLACEMENT,
        contracts::DomainReceiptCommandKind::RefuseReplacement,
        SettledReceipt {
            ids: settlement.ids,
            receipt_created_at: settlement.receipt_created_at,
            result,
            authority,
            heads: Vec::new(),
        },
    );
    Ok(Json(contracts::RefuseReplacementResponse {
        schema_id: contracts::REFUSE_REPLACEMENT_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: ack.correlation_id,
        project_scope: ack.project_scope,
        command_id: ack.command_id,
        author_command_admission_id: ack.author_command_admission_id,
        receipt: ack.receipt,
        project: controlled_project(settlement.response),
        effect,
    }))
}

pub(super) async fn choose_replacement_place(
    State(state): State<Arc<ServerState>>,
    Path((project_id, tool_call_id)): Path<(String, String)>,
    request: Request,
) -> Result<Json<contracts::ChooseReplacementPlaceResponse>, ApiError> {
    let admitted = admit(
        &state,
        &project_id,
        &[&tool_call_id],
        request,
        &CHOOSE_REPLACEMENT_PLACE,
        |body: &contracts::ChooseReplacementPlaceRequest| {
            let input = &body.choose_replacement_place_input;
            valid_uuid(&input.chapter_id)?;
            valid_uuid(&input.manuscript_block_id)?;
            Ok(ChooseReplacementPlaceInput {
                tool_call_id: tool_call_id.clone(),
                chapter_id: input.chapter_id.clone(),
                manuscript_block_id: input.manuscript_block_id.clone(),
                text_digest: input.text_digest.clone(),
                place: input.place as usize,
                change: input.change,
            })
        },
    )
    .await?;
    let settlement = admitted
        .store
        .choose_replacement_place(&admitted.envelope, &admitted.input)
        .await
        .map_err(|error| CHOOSE_REPLACEMENT_PLACE.problem(error))?;
    admitted.hold_first_acknowledgement().await;
    let result = settlement.outcome.receipt_result();
    let effect = match settlement.outcome {
        TransitionOutcome::Applied(applied) => {
            contracts::ChooseReplacementPlaceEffect::AuthoritativeApplied {
                project_activity_position: applied.project_activity_position.to_string(),
            }
        }
        TransitionOutcome::NoEffect(reason) => contracts::ChooseReplacementPlaceEffect::NoEffect {
            reason: contract_reason(&reason)?,
        },
        TransitionOutcome::Conflicted(reason) => {
            contracts::ChooseReplacementPlaceEffect::Conflicted {
                reason: contract_reason(&reason)?,
            }
        }
        TransitionOutcome::Refused(reason) => contracts::ChooseReplacementPlaceEffect::Refused {
            reason: contract_reason(&reason)?,
        },
    };
    let ack = admitted.acknowledgement(
        &CHOOSE_REPLACEMENT_PLACE,
        contracts::DomainReceiptCommandKind::ChooseReplacementPlace,
        SettledReceipt {
            ids: settlement.ids,
            receipt_created_at: settlement.receipt_created_at,
            result,
            authority: None,
            heads: Vec::new(),
        },
    );
    Ok(Json(contracts::ChooseReplacementPlaceResponse {
        schema_id: contracts::CHOOSE_REPLACEMENT_PLACE_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: ack.correlation_id,
        project_scope: ack.project_scope,
        command_id: ack.command_id,
        author_command_admission_id: ack.author_command_admission_id,
        receipt: ack.receipt,
        project: controlled_project(settlement.response),
        effect,
    }))
}

/// The source of a replacement, whose texts have the limits of a search.
pub(super) fn replacement_source(
    source: contracts::ReplacementPlacesSource,
) -> Result<ReplacementSource, ApiError> {
    match source {
        contracts::ReplacementPlacesSource::Suggestion { tool_call_id } => {
            valid_uuid(&tool_call_id)?;
            Ok(ReplacementSource::Suggestion { tool_call_id })
        }
        contracts::ReplacementPlacesSource::Search {
            text,
            replacement,
            choices,
        } => {
            if !replacement_texts_are_valid(&text, &replacement) {
                return Err(invalid_request());
            }
            let choices = (choices.into_iter())
                .map(|choice| {
                    let block_id = canonical_uuid(&choice.manuscript_block_id)?;
                    if !is_sha256_digest(&choice.text_digest) {
                        return Err(invalid_request());
                    }
                    Ok(SearchChoice {
                        block_id,
                        text_digest: choice.text_digest,
                        place: choice.place as usize,
                        change: choice.change,
                    })
                })
                .collect::<Result<_, ApiError>>()?;
            Ok(ReplacementSource::Search {
                pair: ReplacementPair { text, replacement },
                choices,
            })
        }
    }
}

pub(super) async fn read_replacement_places(
    State(state): State<Arc<ServerState>>,
    Path(project_id): Path<String>,
    request: Request,
) -> Result<Json<contracts::ReadReplacementPlacesResponse>, ApiError> {
    let (parts, body_stream) = request.into_parts();
    let headers = parts.headers;
    let scope = authenticate_scope(
        &state,
        &headers,
        &project_id,
        RequestOriginPolicy::SensitiveSafeReadWithRefererFallback,
    )?;
    validate_json_content_type(&headers)?;
    let bytes = to_bytes(body_stream, contracts::AUTHOR_EDIT_MAX_WIRE_BODY_BYTES)
        .await
        .map_err(|_| payload_too_large())?;
    let body = serde_json::from_slice::<contracts::ReadReplacementPlacesRequest>(&bytes)
        .map_err(|_| invalid_request_shape())?;
    if body.schema_id != contracts::READ_REPLACEMENT_PLACES_REQUEST_SCHEMA_ID {
        return Err(invalid_request());
    }
    let source = replacement_source(body.source)?;
    let reader = project_reader(&state).await?;
    let page = reader
        .read_replacement_places(&scope, &source)
        .await
        .map_err(service_unavailable)?
        .ok_or_else(resource_unavailable)?;
    let (state, replaced_counts) = match page.state {
        ReplacementCardState::Waiting => (contracts::ReplacementStateInspect::Waiting, Vec::new()),
        ReplacementCardState::Refused => (contracts::ReplacementStateInspect::Refused, Vec::new()),
        ReplacementCardState::Replaced {
            counts,
            kept_block_ids,
        } => (
            match kept_block_ids.is_empty() {
                true => contracts::ReplacementStateInspect::Replaced,
                false => contracts::ReplacementStateInspect::PartlyReplaced,
            },
            counts.iter().map(u64::to_string).collect(),
        ),
    };
    Ok(Json(contracts::ReadReplacementPlacesResponse {
        schema_id: contracts::READ_REPLACEMENT_PLACES_RESPONSE_SCHEMA_ID.to_owned(),
        correlation_id: Uuid::now_v7().to_string(),
        project_scope: contract_scope(&scope),
        state,
        replaced_counts,
        pairs: (page.pairs.into_iter())
            .map(|pair| contracts::ReplacementPairInspect {
                text: pair.text,
                replacement: pair.replacement,
            })
            .collect(),
        chapters: (page.chapters.into_iter())
            .map(|chapter| contracts::ReplacementChapterInspect {
                chapter_id: chapter.chapter_id,
                blocks: (chapter.blocks.into_iter())
                    .map(|block| contracts::ReplacementBlockInspect {
                        manuscript_block_id: block.manuscript_block_id,
                        text: block.text,
                        text_digest: block.text_digest,
                        held: block.held,
                        places: block.places.into_iter().map(place_inspect).collect(),
                    })
                    .collect(),
            })
            .collect(),
    }))
}

fn place_inspect(place: ShownPlace) -> contracts::ReplacementPlaceInspect {
    let position = |position: usize| u32::try_from(position).unwrap_or(u32::MAX);
    contracts::ReplacementPlaceInspect {
        pair: position(place.pair),
        start: position(place.start),
        end: position(place.end),
        sentence_start: position(place.sentence_start),
        sentence_end: position(place.sentence_end),
        side: match place.side {
            PlaceSide::Change => contracts::ReplacementPlaceSide::Change,
            PlaceSide::Keep => contracts::ReplacementPlaceSide::Keep,
            PlaceSide::Unsure => contracts::ReplacementPlaceSide::Unsure,
        },
        reason: place.reason.map(|reason| match reason {
            ShownReason::Assistant(text) => contracts::ReplacementPlaceReason::Assistant { text },
            ShownReason::ParagraphChanged => contracts::ReplacementPlaceReason::ParagraphChanged,
            ShownReason::ParagraphNew => contracts::ReplacementPlaceReason::ParagraphNew,
            ShownReason::ParagraphAfterCaret => {
                contracts::ReplacementPlaceReason::ParagraphAfterCaret
            }
        }),
        chosen: place.chosen,
    }
}
