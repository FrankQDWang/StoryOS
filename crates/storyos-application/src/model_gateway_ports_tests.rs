//! The current input digest of a Create request (ADR 0085, ADR 0089), and the purpose of the
//! requests of each Run kind.

use storyos_core::ContextSourceClass;

use super::{CreatePurpose, CurrentInput, RequestContextItem};

fn item(
    source_class: ContextSourceClass,
    content: &str,
    full_input_only: bool,
) -> RequestContextItem {
    RequestContextItem {
        source_class,
        content: content.to_owned(),
        full_input_only,
    }
}

fn digest(context: &[RequestContextItem]) -> String {
    CurrentInput {
        author_message: "Help again.",
        chapter_id: "chapter-1",
        passage_resolution: None,
        passage_input: None,
        context,
        declared_targets: &[],
        selection_references: &[],
    }
    .digest()
}

#[test]
fn no_digest_counts_a_skill_of_the_conversation() {
    let own = item(ContextSourceClass::SkillInstruction, "Own Skill.", false);
    let conversation = item(ContextSourceClass::SkillInstruction, "Earlier Skill.", true);
    let selected = vec![own.clone(), conversation];

    assert_eq!(digest(&selected), digest(std::slice::from_ref(&own)));
}

/// The purpose of a decision request of each Run kind. A capture with no kind of its input has
/// no purpose.
#[test]
fn each_run_kind_has_the_purpose_of_its_requests() {
    use storyos_core::{AgentRunKind, CaptureInputKind};
    let chapter = Some(CaptureInputKind::Chapter);
    assert_eq!(
        (
            AgentRunKind::ALL.map(|kind| CreatePurpose::of_run(kind, chapter)),
            CreatePurpose::of_run(AgentRunKind::MemoryCapture, None),
        ),
        (
            [
                Some(CreatePurpose::Decision),
                Some(CreatePurpose::MemoryCapture(CaptureInputKind::Chapter)),
                Some(CreatePurpose::MemoryConsolidation),
                Some(CreatePurpose::IntentPass),
                Some(CreatePurpose::Subrun)
            ],
            None
        )
    );
}
