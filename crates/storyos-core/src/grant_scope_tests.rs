use super::{GrantFacts, GrantScope, admit_disclosure};
use crate::assemble_context::{ProjectionMode, SelectedProjection};
use crate::shared_tests::targeted_passage_assembly;
use crate::{
    ContextSourceClass, CurrentPassageAssembly, CurrentPassageAssemblyRecord, PassageContextTarget,
    assemble_current_passage_context, assemble_passage_collection, decode_assembly_record,
    encode_assembly_record,
};

fn passage(chapter_id: &str, body: &str) -> CurrentPassageAssembly {
    CurrentPassageAssembly {
        chapter_id: chapter_id.to_owned(),
        chapter_revision_id: Some(format!("{chapter_id}-rev")),
        proposal_target_block_ids: Some(vec![format!("{chapter_id}-block")]),
        ..targeted_passage_assembly("Help with this passage.", body)
    }
}

fn facts(request: &CurrentPassageAssemblyRecord) -> GrantFacts<'_> {
    GrantFacts {
        owner_user_id: "user-1",
        project_id: "proj-1",
        grant_scope: Some("project_writing_assistance_v1"),
        grant_identity: Some("dest-1"),
        binding_identity: Some("dest-1"),
        request: Some(request),
    }
}

#[test]
fn the_scope_covers_the_current_chapter_and_a_collection_of_other_chapters() {
    let current = assemble_current_passage_context(&passage("ch-1", "The tide turned."));
    let collection = assemble_passage_collection(
        &passage("ch-1", "The tide turned."),
        ["ch-1", "ch-2"]
            .map(|chapter_id| PassageContextTarget {
                chapter_id: chapter_id.to_owned(),
                base_authoritative_revision_id: format!("{chapter_id}-rev"),
                manuscript_block_ids: vec![format!("{chapter_id}-block")],
            })
            .to_vec(),
        &[
            passage("ch-1", "The tide turned."),
            passage("ch-2", "A lantern crossed the river."),
        ],
    );

    assert_eq!(
        [
            admit_disclosure(&facts(&current)),
            admit_disclosure(&facts(&collection))
        ],
        [Ok(GrantScope::ProjectWritingAssistanceV1); 2]
    );
}

#[test]
fn each_request_outside_the_scope_refuses() {
    let request = assemble_current_passage_context(&passage("ch-1", "The tide turned."));
    let mut host_control = request.clone();
    host_control.selected.push(SelectedProjection {
        source_class: ContextSourceClass::HostControl,
        source_version: "req-1".to_owned(),
        projection_mode: ProjectionMode::ExactRequired,
        token_count: 4,
        content: "host".to_owned(),
    });
    let mut other_destination = request.clone();
    other_destination.operation_requirement.destination_identity = "dest-2".to_owned();
    let base = facts(&request);

    assert_eq!(
        [
            GrantFacts {
                grant_scope: None,
                ..base
            },
            GrantFacts {
                grant_scope: Some("project_writing_assistance_v0"),
                ..base
            },
            GrantFacts {
                project_id: "proj-2",
                ..base
            },
            GrantFacts {
                owner_user_id: "user-2",
                ..base
            },
            facts(&other_destination),
            GrantFacts {
                binding_identity: Some("dest-2"),
                ..base
            },
            GrantFacts {
                grant_identity: None,
                ..base
            },
            facts(&host_control),
            GrantFacts {
                request: None,
                ..base
            },
        ]
        .map(|facts| admit_disclosure(&facts)),
        [Err("disclosure_outside_grant"); 9]
    );
}

#[test]
fn a_stored_purpose_that_the_scope_does_not_name_decodes_to_no_request() {
    let request = assemble_current_passage_context(&passage("ch-1", "The tide turned."));
    let mut stored = encode_assembly_record(&request);
    let current = decode_assembly_record(&stored);
    stored["operation_requirement"]["purpose"] = serde_json::json!("research");

    assert_eq!(current.as_ref(), Some(&request));
    assert_eq!(decode_assembly_record(&stored), None);
    assert_eq!(
        admit_disclosure(&GrantFacts {
            request: None,
            ..facts(&request)
        }),
        Err("disclosure_outside_grant")
    );
}

#[test]
fn only_scope_v2_covers_the_compaction_summary_request() {
    let decision = assemble_current_passage_context(&passage("ch-1", "The tide turned."));
    let summary = crate::compaction_assembly_record(&decision, &[]);
    let with_scope = |scope| GrantFacts {
        grant_scope: Some(scope),
        ..facts(&summary)
    };

    assert_eq!(
        [
            admit_disclosure(&with_scope("project_writing_assistance_v1")),
            admit_disclosure(&with_scope("project_writing_assistance_v2")),
            admit_disclosure(&GrantFacts {
                grant_scope: Some("project_writing_assistance_v2"),
                ..facts(&decision)
            }),
        ],
        [
            Err("disclosure_outside_grant"),
            Ok(GrantScope::ProjectWritingAssistanceV2),
            Ok(GrantScope::ProjectWritingAssistanceV2),
        ]
    );
    assert!(summary.selected.is_empty());
}

#[test]
fn only_the_third_scope_covers_a_tool_result() {
    let mut request = assemble_current_passage_context(&passage("ch-1", "The tide turned."));
    request.selected.push(SelectedProjection {
        source_class: ContextSourceClass::ToolResult,
        source_version: "tool-call-1".to_owned(),
        projection_mode: ProjectionMode::ExactRequired,
        token_count: 4,
        content: "data".to_owned(),
    });

    assert_eq!(
        [
            "project_writing_assistance_v1",
            "project_writing_assistance_v2",
            "project_writing_assistance_v3",
            "research_tool_v1",
        ]
        .map(|scope| admit_disclosure(&GrantFacts {
            grant_scope: Some(scope),
            ..facts(&request)
        })),
        [
            Err("disclosure_outside_grant"),
            Err("disclosure_outside_grant"),
            Ok(GrantScope::ProjectWritingAssistanceV3),
            Err("disclosure_outside_grant"),
        ]
    );
}

const SKILL_CLASSES: [ContextSourceClass; 3] = [
    ContextSourceClass::SkillCatalog,
    ContextSourceClass::SkillInstruction,
    ContextSourceClass::SkillResource,
];

fn with_item(
    mut request: CurrentPassageAssemblyRecord,
    source_class: ContextSourceClass,
) -> CurrentPassageAssemblyRecord {
    request.selected.push(SelectedProjection {
        source_class,
        source_version: "source-1".to_owned(),
        projection_mode: ProjectionMode::ExactRequired,
        token_count: 4,
        content: "text".to_owned(),
    });
    request
}

#[test]
fn only_the_fourth_scope_covers_the_skill_source_classes_and_it_keeps_the_third_scope() {
    let request = assemble_current_passage_context(&passage("ch-1", "The tide turned."));
    let scopes = [
        "project_writing_assistance_v1",
        "project_writing_assistance_v2",
        "project_writing_assistance_v3",
        "project_writing_assistance_v4",
        "research_tool_v1",
    ];
    let admitted = |request: &CurrentPassageAssemblyRecord| {
        scopes.map(|scope| {
            admit_disclosure(&GrantFacts {
                grant_scope: Some(scope),
                ..facts(request)
            })
            .is_ok()
        })
    };
    let third_scope = with_item(
        with_item(request.clone(), ContextSourceClass::ConversationSummary),
        ContextSourceClass::ToolResult,
    );
    let summary = crate::compaction_assembly_record(&request, &[]);

    assert_eq!(
        SKILL_CLASSES.map(|class| admitted(&with_item(request.clone(), class))),
        [[false, false, false, true, false]; 3]
    );
    assert_eq!(
        [admitted(&third_scope), admitted(&summary)],
        [
            [false, false, true, true, false],
            [false, true, true, true, false]
        ]
    );
}

/// The Stage 7 source classes (ADR 0094, ADR 0095).
const STAGE_7_CLASSES: [ContextSourceClass; 10] = [
    ContextSourceClass::ChapterList,
    ContextSourceClass::ManuscriptReadResult,
    ContextSourceClass::ManuscriptSearchResult,
    ContextSourceClass::MemoryIndex,
    ContextSourceClass::MemoryReadResult,
    ContextSourceClass::MemorySearchResult,
    ContextSourceClass::MemoryCaptureInput,
    ContextSourceClass::MemoryDeleteMarks,
    ContextSourceClass::MemoryEntries,
    ContextSourceClass::MemoryObservations,
];

/// This test is the one owner of the refusal of a Stage 7 item or Purpose under an
/// earlier scope.
#[test]
fn each_scope_from_the_fifth_names_the_classes_and_the_purposes_of_its_stage() {
    let request = assemble_current_passage_context(&passage("ch-1", "The tide turned."));
    let scopes = [
        "project_writing_assistance_v1",
        "project_writing_assistance_v2",
        "project_writing_assistance_v3",
        "project_writing_assistance_v4",
        "project_writing_assistance_v5",
        "project_writing_assistance_v6",
        "project_writing_assistance_v7",
        "project_writing_assistance_v8",
        "project_writing_assistance_v9",
        "research_tool_v1",
    ];
    let admitted = |request: &CurrentPassageAssemblyRecord| {
        scopes.map(|scope| {
            admit_disclosure(&GrantFacts {
                grant_scope: Some(scope),
                ..facts(request)
            })
            .is_ok()
        })
    };
    let with_purpose = |purpose| {
        let mut request = request.clone();
        request.operation_requirement.purpose = purpose;
        request
    };
    let fourth_scope = SKILL_CLASSES.into_iter().fold(
        with_item(
            with_item(request.clone(), ContextSourceClass::ConversationSummary),
            ContextSourceClass::ToolResult,
        ),
        with_item,
    );
    let summary = crate::compaction_assembly_record(&request, &[]);

    assert_eq!(
        STAGE_7_CLASSES.map(|class| admitted(&with_item(request.clone(), class))),
        [[
            false, false, false, false, true, true, true, true, true, false
        ]; 10]
    );
    assert_eq!(
        [
            crate::assemble_context::ContextPurpose::MemoryCapture,
            crate::assemble_context::ContextPurpose::MemoryConsolidation,
        ]
        .map(|purpose| admitted(&with_purpose(purpose))),
        [[
            false, false, false, false, true, true, true, true, true, false
        ]; 2]
    );
    // The sixth scope names the Stage 11 class and Purpose first (ADR 0101).
    assert_eq!(
        [
            admitted(&with_item(
                request.clone(),
                ContextSourceClass::CharacterFile
            )),
            admitted(&with_purpose(
                crate::assemble_context::ContextPurpose::IntentPass
            )),
        ],
        [[
            false, false, false, false, false, true, true, true, true, false
        ]; 2]
    );
    assert_eq!(
        [admitted(&fourth_scope), admitted(&summary)],
        [
            [
                false, false, false, true, true, true, true, true, true, false
            ],
            [false, true, true, true, true, true, true, true, true, false]
        ]
    );
    // The seventh scope names the final answer of an earlier turn first (ADR 0102), and the ninth one the
    // replacement suggestion (ADR 0170).
    assert_eq!(
        [
            ContextSourceClass::EarlierAnswer,
            ContextSourceClass::ReplacementSuggestion,
        ]
        .map(|class| admitted(&with_item(request.clone(), class))),
        [
            [
                false, false, false, false, false, false, true, true, true, false
            ],
            [
                false, false, false, false, false, false, false, false, true, false
            ],
        ]
    );
    // The eighth scope names the brief and the Purpose of a Subrun first (ADR 0103).
    assert_eq!(
        [
            admitted(&with_item(request.clone(), ContextSourceClass::SubrunBrief)),
            admitted(&with_purpose(
                crate::assemble_context::ContextPurpose::Subrun
            )),
        ],
        [[
            false, false, false, false, false, false, false, true, true, false
        ]; 2]
    );
    assert_eq!(
        (
            GrantScope::CURRENT,
            GrantScope::parse("project_writing_assistance_v9").map(GrantScope::as_str),
        ),
        (
            GrantScope::ProjectWritingAssistanceV9,
            Some("project_writing_assistance_v9"),
        )
    );
}
