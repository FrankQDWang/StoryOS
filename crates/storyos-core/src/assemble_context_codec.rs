use super::{
    ConsideredSource, ContextBlockReason, ContextCause, ContextPurpose, ContextSourceClass,
    ContextSufficiency, CurrentPassageAssemblyRecord, DestinationIo, HostControlRecord,
    InstructionBindingInput, ManifestCommit, OperationRequirementRecord, ProjectionMode,
    RejectedSource, RejectionReason, SelectedProjection, TOKEN_COUNTING_PROFILE_REVISION,
};

/// A record from before ADR 0052 names no limit. Its assembly ran under 10,000 tokens.
const LEGACY_CONTEXT_ITEM_TOKEN_LIMIT: u64 = 10_000;

pub fn encode_assembly_record(record: &CurrentPassageAssemblyRecord) -> serde_json::Value {
    let mut payload = serde_json::json!({
        "operation_requirement": {
            "operation_requirement_id": record.operation_requirement.operation_requirement_id,
            "input_snapshot_id": record.operation_requirement.input_snapshot_id,
            "run_id": record.operation_requirement.run_id,
            "owner_user_id": record.operation_requirement.owner_user_id,
            "project_id": record.operation_requirement.project_id,
            "purpose": encode_purpose(record.operation_requirement.purpose),
            "chapter_id": record.operation_requirement.chapter_id,
            "chapter_revision_id": record.operation_requirement.chapter_revision_id,
            "proposal_target_block_ids": record.operation_requirement.proposal_target_block_ids,
            "instruction": encode_instruction(&record.operation_requirement.instruction),
            "destination_identity": record.operation_requirement.destination_identity,
            "item_token_limit": record.operation_requirement.item_token_limit,
        },
        "sufficiency": encode_sufficiency(&record.sufficiency),
        "considered": record.considered.iter().map(encode_considered).collect::<Vec<_>>(),
        "selected": record.selected.iter().map(encode_selected).collect::<Vec<_>>(),
        "rejected": record.rejected.iter().map(encode_rejected).collect::<Vec<_>>(),
        "token_counting_profile_revision": record.token_counting_profile_revision,
        "token_counting_algorithm_revision": record.token_counting_algorithm_revision,
        "destination_and_outbound": record.manifests.destination_and_outbound,
    });
    if record
        .operation_requirement
        .proposal_target_block_ids
        .is_none()
    {
        payload["operation_requirement"]
            .as_object_mut()
            .expect("encoded requirement object")
            .remove("proposal_target_block_ids");
    }
    if let Some(targets) = &record.operation_requirement.passage_targets {
        payload["operation_requirement"]["passage_targets"] = serde_json::json!(targets);
    }
    if let Some(target) = &record.operation_requirement.candidate_target {
        payload["operation_requirement"]["candidate_target"] = serde_json::json!(target);
    }
    if let Some(references) = &record.operation_requirement.selection_references {
        payload["operation_requirement"]["selection_references"] = serde_json::json!(references);
    }
    if let Some(candidates) = &record.operation_requirement.open_candidates {
        payload["operation_requirement"]["open_candidates"] = serde_json::json!(candidates);
    }
    if let Some(sources) = &record.operation_requirement.tool_results {
        payload["operation_requirement"]["cause"] = serde_json::json!("tool_result_continuation");
        payload["operation_requirement"]["tool_results"] = serde_json::json!(sources);
    }
    if record.operation_requirement.cause == ContextCause::HostSchedule {
        payload["operation_requirement"]["cause"] = serde_json::json!("host_schedule");
    }
    if let Some(sources) = &record.operation_requirement.earlier_author_messages {
        payload["operation_requirement"]["earlier_author_messages"] = serde_json::json!(sources);
    }
    if let Some(earlier) = &record.operation_requirement.earlier_turns {
        payload["operation_requirement"]["earlier_turns"] = serde_json::json!(earlier);
    }
    if let Some(requirements) = &record.operation_requirement.skill_requirements {
        payload["operation_requirement"]["skill_requirements"] = serde_json::json!(requirements);
    }
    if let Some(catalog) = &record.operation_requirement.skill_catalog {
        payload["operation_requirement"]["skill_catalog"] = serde_json::json!(catalog);
    }
    if let Some(revision) = record.operation_requirement.memory_revision {
        payload["operation_requirement"]["memory_revision"] = serde_json::json!(revision);
    }
    // The Chapters of the Working text with no prose, for the comparison of a later Run (ADR 0173). A part of
    // a Block is no read of it.
    let limited_blocks = &record.operation_requirement.limited_blocks;
    let is_whole = |block_id: &String| {
        !(limited_blocks.iter())
            .any(|limited| limited.is_part() && limited.manuscript_block_id == *block_id)
    };
    let shown: Vec<crate::ShownChapter> = (crate::request_chapters(record).into_iter())
        .map(|chapter| crate::ShownChapter {
            open_candidates: None,
            read_blocks: (chapter.read_blocks)
                .map(|blocks| blocks.into_iter().filter(is_whole).collect()),
            ..chapter
        })
        .collect();
    if !shown.is_empty() {
        payload["operation_requirement"]["shown_chapters"] = serde_json::json!(shown);
    }
    for (name, chapters) in [
        (
            "changed_chapters",
            &record.operation_requirement.changed_chapters,
        ),
        (
            "continued_changed_chapters",
            &record.operation_requirement.continued_changed_chapters,
        ),
    ] {
        if !chapters.is_empty() {
            payload["operation_requirement"][name] = serde_json::json!(chapters);
        }
    }
    if let Some(writing_scope) = &record.operation_requirement.writing_scope {
        payload["operation_requirement"]["writing_scope"] = serde_json::json!(writing_scope);
    }
    if !record.operation_requirement.limited_blocks.is_empty() {
        payload["operation_requirement"]["limited_blocks"] =
            serde_json::json!(record.operation_requirement.limited_blocks);
    }
    if let Some(resolution) = record.operation_requirement.ordinary_resolution {
        payload["operation_requirement"]["ordinary_resolution"] = serde_json::json!({
            "profile_revision": crate::ORDINARY_PASSAGE_PROFILE, "disposition": resolution,
            "metadata_limit_profile": "storyos.foundation.absolute.v1",
            "position_limit": super::super::ordinary_passage_request::ORDINARY_REFERENCE_POSITION_LIMIT,
            "reference_limit": super::super::ordinary_passage_request::ORDINARY_REFERENCE_CLAUSE_LIMIT,
        });
    }
    payload
}

pub fn decode_assembly_record(value: &serde_json::Value) -> Option<CurrentPassageAssemblyRecord> {
    let requirement = value.get("operation_requirement")?;
    let instruction = decode_instruction(requirement.get("instruction")?)?;
    let considered = value
        .get("considered")?
        .as_array()?
        .iter()
        .map(decode_considered)
        .collect::<Option<Vec<_>>>()?;
    let selected = value
        .get("selected")?
        .as_array()?
        .iter()
        .map(decode_selected)
        .collect::<Option<Vec<_>>>()?;
    let rejected = value
        .get("rejected")?
        .as_array()?
        .iter()
        .map(decode_rejected)
        .collect::<Option<Vec<_>>>()?;
    let destination_and_outbound = value.get("destination_and_outbound")?.as_bool()?;
    Some(CurrentPassageAssemblyRecord {
        operation_requirement: OperationRequirementRecord {
            operation_requirement_id: requirement
                .get("operation_requirement_id")?
                .as_str()?
                .to_owned(),
            input_snapshot_id: requirement.get("input_snapshot_id")?.as_str()?.to_owned(),
            run_id: requirement.get("run_id")?.as_str()?.to_owned(),
            owner_user_id: requirement.get("owner_user_id")?.as_str()?.to_owned(),
            project_id: requirement.get("project_id")?.as_str()?.to_owned(),
            // A record from before the Purpose field has only the current-passage Purpose.
            purpose: match requirement.get("purpose") {
                None => ContextPurpose::CurrentPassageAssistance,
                Some(value) => decode_purpose(value.as_str()?)?,
            },
            cause: match requirement.get("cause").map(serde_json::Value::as_str) {
                None => ContextCause::AuthorRequest,
                Some(Some("tool_result_continuation")) => ContextCause::ToolResultContinuation,
                Some(Some("host_schedule")) => ContextCause::HostSchedule,
                Some(_) => return None,
            },
            chapter_id: match requirement.get("chapter_id")? {
                serde_json::Value::Null => None,
                value => Some(value.as_str()?.to_owned()),
            },
            chapter_revision_id: match requirement.get("chapter_revision_id")? {
                serde_json::Value::Null => None,
                value => Some(value.as_str()?.to_owned()),
            },
            proposal_target_block_ids: match requirement.get("proposal_target_block_ids") {
                None => None,
                Some(serde_json::Value::Array(ids)) => Some(
                    ids.iter()
                        .map(|id| id.as_str().map(str::to_owned))
                        .collect::<Option<Vec<_>>>()?,
                ),
                Some(_) => return None,
            },
            candidate_target: match requirement.get("candidate_target") {
                Some(value) => Some(serde_json::from_value(value.clone()).ok()?),
                None => None,
            },
            selection_references: requirement
                .get("selection_references")
                .map(|value| serde_json::from_value(value.clone()))
                .transpose()
                .ok()?,
            open_candidates: requirement
                .get("open_candidates")
                .map(|value| serde_json::from_value(value.clone()))
                .transpose()
                .ok()?,
            passage_targets: requirement
                .get("passage_targets")
                .map(|value| serde_json::from_value(value.clone()))
                .transpose()
                .ok()?,
            tool_results: requirement
                .get("tool_results")
                .map(|value| serde_json::from_value(value.clone()))
                .transpose()
                .ok()?,
            earlier_author_messages: requirement
                .get("earlier_author_messages")
                .map(|value| serde_json::from_value(value.clone()))
                .transpose()
                .ok()?,
            earlier_turns: requirement
                .get("earlier_turns")
                .map(|value| serde_json::from_value(value.clone()))
                .transpose()
                .ok()?,
            skill_requirements: requirement
                .get("skill_requirements")
                .map(|value| serde_json::from_value(value.clone()))
                .transpose()
                .ok()?,
            skill_catalog: requirement
                .get("skill_catalog")
                .map(|value| serde_json::from_value(value.clone()))
                .transpose()
                .ok()?,
            memory_revision: match requirement.get("memory_revision") {
                Some(value) => Some(value.as_u64()?),
                None => None,
            },
            changed_chapters: decode_addresses(requirement.get("changed_chapters"))?,
            continued_changed_chapters: decode_addresses(
                requirement.get("continued_changed_chapters"),
            )?,
            writing_scope: requirement
                .get("writing_scope")
                .map(|value| serde_json::from_value(value.clone()))
                .transpose()
                .ok()?,
            limited_blocks: match requirement.get("limited_blocks") {
                Some(value) => serde_json::from_value(value.clone()).ok()?,
                None => Vec::new(),
            },
            ordinary_resolution: match requirement.get("ordinary_resolution") {
                Some(value) if value["profile_revision"] == crate::ORDINARY_PASSAGE_PROFILE => {
                    Some(serde_json::from_value(value["disposition"].clone()).ok()?)
                }
                Some(_) => return None,
                None => None,
            },
            instruction,
            destination_identity: requirement
                .get("destination_identity")?
                .as_str()?
                .to_owned(),
            item_token_limit: match requirement.get("item_token_limit") {
                Some(limit) => limit.as_u64()?,
                None => LEGACY_CONTEXT_ITEM_TOKEN_LIMIT,
            },
            token_counting_profile_revision: TOKEN_COUNTING_PROFILE_REVISION.to_owned(),
        },
        sufficiency: decode_sufficiency(value.get("sufficiency")?)?,
        considered,
        selected,
        rejected,
        host_control: HostControlRecord {
            distinct_from_destination: true,
            destination_visible: false,
        },
        token_counting_profile_revision: value
            .get("token_counting_profile_revision")?
            .as_str()?
            .to_owned(),
        token_counting_algorithm_revision: value
            .get("token_counting_algorithm_revision")?
            .as_str()?
            .to_owned(),
        manifests: ManifestCommit {
            assembly: true,
            destination_and_outbound,
        },
        destination_io: DestinationIo::None,
    })
}

fn decode_addresses(value: Option<&serde_json::Value>) -> Option<Vec<i64>> {
    value.map_or(Some(Vec::new()), |value| {
        serde_json::from_value(value.clone()).ok()
    })
}

fn encode_instruction(instruction: &InstructionBindingInput) -> serde_json::Value {
    match instruction {
        InstructionBindingInput::Absent => serde_json::json!({"kind": "absent"}),
        InstructionBindingInput::RequiredRevision {
            revision_id,
            available,
        } => serde_json::json!({
            "kind": "required_revision",
            "revision_id": revision_id,
            "available": available,
        }),
    }
}

fn decode_instruction(value: &serde_json::Value) -> Option<InstructionBindingInput> {
    match value.get("kind")?.as_str()? {
        "absent" => Some(InstructionBindingInput::Absent),
        "required_revision" => Some(InstructionBindingInput::RequiredRevision {
            revision_id: value.get("revision_id")?.as_str()?.to_owned(),
            available: value.get("available")?.as_bool()?,
        }),
        _ => None,
    }
}

fn encode_sufficiency(sufficiency: &ContextSufficiency) -> serde_json::Value {
    match sufficiency {
        ContextSufficiency::Complete => serde_json::json!({"kind": "complete"}),
        ContextSufficiency::Blocked { reasons } => serde_json::json!({
            "kind": "blocked",
            "reasons": reasons.iter().map(encode_block_reason).collect::<Vec<_>>(),
        }),
    }
}

fn decode_sufficiency(value: &serde_json::Value) -> Option<ContextSufficiency> {
    match value.get("kind")?.as_str()? {
        "complete" => Some(ContextSufficiency::Complete),
        "blocked" => Some(ContextSufficiency::Blocked {
            reasons: value
                .get("reasons")?
                .as_array()?
                .iter()
                .map(decode_block_reason)
                .collect::<Option<Vec<_>>>()?,
        }),
        _ => None,
    }
}

fn encode_block_reason(reason: &ContextBlockReason) -> serde_json::Value {
    match reason {
        ContextBlockReason::ExactRequiredOverLimit { source_class } => serde_json::json!({
            "kind": "exact_required_over_limit",
            "source_class": encode_source_class(*source_class),
        }),
        ContextBlockReason::RequiredInstructionRevisionUnavailable => {
            serde_json::json!({"kind": "required_instruction_revision_unavailable"})
        }
        ContextBlockReason::WorkingTargetRevisionUnavailable => {
            serde_json::json!({"kind": "working_target_revision_unavailable"})
        }
        ContextBlockReason::ToolResultUnavailable => {
            serde_json::json!({"kind": "tool_result_unavailable"})
        }
    }
}

fn decode_block_reason(value: &serde_json::Value) -> Option<ContextBlockReason> {
    match value.get("kind")?.as_str()? {
        "exact_required_over_limit" => Some(ContextBlockReason::ExactRequiredOverLimit {
            source_class: decode_source_class(value.get("source_class")?.as_str()?)?,
        }),
        "required_instruction_revision_unavailable" => {
            Some(ContextBlockReason::RequiredInstructionRevisionUnavailable)
        }
        "working_target_revision_unavailable" => {
            Some(ContextBlockReason::WorkingTargetRevisionUnavailable)
        }
        "tool_result_unavailable" => Some(ContextBlockReason::ToolResultUnavailable),
        _ => None,
    }
}

fn encode_considered(source: &ConsideredSource) -> serde_json::Value {
    serde_json::json!({
        "source_class": encode_source_class(source.source_class),
        "source_version": source.source_version,
        "token_count": source.token_count,
        "eligible": source.eligible,
    })
}

fn decode_considered(value: &serde_json::Value) -> Option<ConsideredSource> {
    Some(ConsideredSource {
        source_class: decode_source_class(value.get("source_class")?.as_str()?)?,
        source_version: value.get("source_version")?.as_str()?.to_owned(),
        token_count: value.get("token_count")?.as_u64()?,
        eligible: value.get("eligible")?.as_bool()?,
    })
}

fn encode_selected(source: &SelectedProjection) -> serde_json::Value {
    serde_json::json!({
        "source_class": encode_source_class(source.source_class),
        "source_version": source.source_version,
        "projection_mode": match source.projection_mode {
            ProjectionMode::ExactRequired => "exact_required",
            ProjectionMode::DerivedSummary => "derived_summary",
            ProjectionMode::DeterministicExcerpt => "deterministic_excerpt",
            ProjectionMode::ToolResultStub => "tool_result_stub",
        },
        "token_count": source.token_count,
        "content": source.content,
    })
}

fn decode_selected(value: &serde_json::Value) -> Option<SelectedProjection> {
    Some(SelectedProjection {
        source_class: decode_source_class(value.get("source_class")?.as_str()?)?,
        source_version: value.get("source_version")?.as_str()?.to_owned(),
        projection_mode: match value.get("projection_mode")?.as_str()? {
            "exact_required" => ProjectionMode::ExactRequired,
            "derived_summary" => ProjectionMode::DerivedSummary,
            "deterministic_excerpt" => ProjectionMode::DeterministicExcerpt,
            "tool_result_stub" => ProjectionMode::ToolResultStub,
            _ => return None,
        },
        token_count: value.get("token_count")?.as_u64()?,
        content: value.get("content")?.as_str()?.to_owned(),
    })
}

fn encode_rejected(source: &RejectedSource) -> serde_json::Value {
    serde_json::json!({
        "source_class": encode_source_class(source.source_class),
        "source_version": source.source_version,
        "token_count": source.token_count,
        "reason": match source.reason {
            RejectionReason::OverItemTokenLimit => "over_item_token_limit",
            RejectionReason::OverCollectionTokenLimit => "over_collection_token_limit",
            RejectionReason::RequiredRevisionUnavailable => "required_revision_unavailable",
            RejectionReason::WorkingTargetRevisionUnavailable => {
                "working_target_revision_unavailable"
            }
            RejectionReason::ToolResultUnavailable => "tool_result_unavailable",
        },
    })
}

fn decode_rejected(value: &serde_json::Value) -> Option<RejectedSource> {
    Some(RejectedSource {
        source_class: decode_source_class(value.get("source_class")?.as_str()?)?,
        source_version: value.get("source_version")?.as_str()?.to_owned(),
        token_count: value.get("token_count")?.as_u64()?,
        reason: match value.get("reason")?.as_str()? {
            "over_item_token_limit" => RejectionReason::OverItemTokenLimit,
            "over_collection_token_limit" => RejectionReason::OverCollectionTokenLimit,
            "required_revision_unavailable" => RejectionReason::RequiredRevisionUnavailable,
            "working_target_revision_unavailable" => {
                RejectionReason::WorkingTargetRevisionUnavailable
            }
            "tool_result_unavailable" => RejectionReason::ToolResultUnavailable,
            _ => return None,
        },
    })
}

fn encode_purpose(purpose: ContextPurpose) -> &'static str {
    match purpose {
        ContextPurpose::CurrentPassageAssistance => "current_passage_assistance",
        ContextPurpose::ActiveContextCompaction => "active_context_compaction",
        ContextPurpose::MemoryCapture => "memory_capture",
        ContextPurpose::MemoryConsolidation => "memory_consolidation",
        ContextPurpose::IntentPass => "intent_pass",
        ContextPurpose::Subrun => "subrun",
    }
}

fn decode_purpose(value: &str) -> Option<ContextPurpose> {
    match value {
        "current_passage_assistance" => Some(ContextPurpose::CurrentPassageAssistance),
        "active_context_compaction" => Some(ContextPurpose::ActiveContextCompaction),
        "memory_capture" => Some(ContextPurpose::MemoryCapture),
        "memory_consolidation" => Some(ContextPurpose::MemoryConsolidation),
        "intent_pass" => Some(ContextPurpose::IntentPass),
        "subrun" => Some(ContextPurpose::Subrun),
        _ => None,
    }
}

impl ContextSourceClass {
    /// The persisted name of the class.
    pub fn name(self) -> &'static str {
        encode_source_class(self)
    }
}

fn encode_source_class(class: ContextSourceClass) -> &'static str {
    match class {
        ContextSourceClass::HostControl => "host_control",
        ContextSourceClass::AuthorInstruction => "author_instruction",
        ContextSourceClass::WorkingTarget => "working_target",
        ContextSourceClass::InstructionBinding => "instruction_binding",
        ContextSourceClass::ConversationSummary => "conversation_summary",
        ContextSourceClass::ToolResult => "tool_result",
        ContextSourceClass::SkillCatalog => "skill_catalog",
        ContextSourceClass::SkillInstruction => "skill_instruction",
        ContextSourceClass::SkillResource => "skill_resource",
        ContextSourceClass::ChapterList => "chapter_list",
        ContextSourceClass::ManuscriptReadResult => "manuscript_read_result",
        ContextSourceClass::ManuscriptSearchResult => "manuscript_search_result",
        ContextSourceClass::MemoryIndex => "memory_index",
        ContextSourceClass::MemoryReadResult => "memory_read_result",
        ContextSourceClass::MemorySearchResult => "memory_search_result",
        ContextSourceClass::MemoryCaptureInput => "memory_capture_input",
        ContextSourceClass::MemoryDeleteMarks => "memory_delete_marks",
        ContextSourceClass::MemoryEntries => "memory_entries",
        ContextSourceClass::MemoryObservations => "memory_observations",
        ContextSourceClass::CharacterFile => "character_file",
        ContextSourceClass::EarlierAnswer => "earlier_answer",
        ContextSourceClass::ReplacementSuggestion => "replacement_suggestion",
        ContextSourceClass::SubrunBrief => "subrun_brief",
    }
}

fn decode_source_class(value: &str) -> Option<ContextSourceClass> {
    match value {
        "host_control" => Some(ContextSourceClass::HostControl),
        "author_instruction" => Some(ContextSourceClass::AuthorInstruction),
        "working_target" => Some(ContextSourceClass::WorkingTarget),
        "instruction_binding" => Some(ContextSourceClass::InstructionBinding),
        "conversation_summary" => Some(ContextSourceClass::ConversationSummary),
        "tool_result" => Some(ContextSourceClass::ToolResult),
        "skill_catalog" => Some(ContextSourceClass::SkillCatalog),
        "skill_instruction" => Some(ContextSourceClass::SkillInstruction),
        "skill_resource" => Some(ContextSourceClass::SkillResource),
        "chapter_list" => Some(ContextSourceClass::ChapterList),
        "manuscript_read_result" => Some(ContextSourceClass::ManuscriptReadResult),
        "manuscript_search_result" => Some(ContextSourceClass::ManuscriptSearchResult),
        "memory_index" => Some(ContextSourceClass::MemoryIndex),
        "memory_read_result" => Some(ContextSourceClass::MemoryReadResult),
        "memory_search_result" => Some(ContextSourceClass::MemorySearchResult),
        "memory_capture_input" => Some(ContextSourceClass::MemoryCaptureInput),
        "memory_delete_marks" => Some(ContextSourceClass::MemoryDeleteMarks),
        "memory_entries" => Some(ContextSourceClass::MemoryEntries),
        "memory_observations" => Some(ContextSourceClass::MemoryObservations),
        "character_file" => Some(ContextSourceClass::CharacterFile),
        "earlier_answer" => Some(ContextSourceClass::EarlierAnswer),
        "replacement_suggestion" => Some(ContextSourceClass::ReplacementSuggestion),
        "subrun_brief" => Some(ContextSourceClass::SubrunBrief),
        _ => None,
    }
}
