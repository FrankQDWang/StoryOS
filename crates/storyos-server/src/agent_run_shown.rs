//! The wire form of the data of a Run that the panel shows for an exchange. The Run read and the
//! Conversation read give them in the same form (ADR 0115).

use storyos_application::SubrunEntry;
use storyos_contracts as contracts;
use storyos_core::{ManuscriptUse, PlanStep, PlanStepStatus, SkillUse};

/// No field when the Run used no Skill (ADR 0089 section 8).
pub(super) fn skill_uses(uses: Option<Vec<SkillUse>>) -> Option<Vec<contracts::SkillUseInspect>> {
    uses.filter(|uses| !uses.is_empty()).map(|uses| {
        uses.into_iter()
            .map(|skill_use| match skill_use {
                SkillUse::AuthorSelected { name } => {
                    contracts::SkillUseInspect::AuthorSelected { name }
                }
                SkillUse::AgentSelected { name, reason } => {
                    contracts::SkillUseInspect::AgentSelected { name, reason }
                }
            })
            .collect()
    })
}

/// No field when the Run has no manuscript Tool use (ADR 0095 section 1).
pub(super) fn manuscript_uses(
    uses: Option<Vec<ManuscriptUse>>,
) -> Option<Vec<contracts::ManuscriptUseInspect>> {
    uses.filter(|uses| !uses.is_empty()).map(|uses| {
        uses.into_iter()
            .map(|manuscript_use| match manuscript_use {
                ManuscriptUse::ChapterRead { chapter_id, title } => {
                    contracts::ManuscriptUseInspect::ChapterRead { chapter_id, title }
                }
                ManuscriptUse::KeywordSearch { query } => {
                    contracts::ManuscriptUseInspect::KeywordSearch { query }
                }
                ManuscriptUse::HybridSearch { question } => {
                    contracts::ManuscriptUseInspect::HybridSearch { question }
                }
            })
            .collect()
    })
}

pub(super) fn plan(steps: Option<Vec<PlanStep>>) -> Option<Vec<contracts::PlanStepInspect>> {
    steps.map(|steps| {
        steps
            .into_iter()
            .map(|step| contracts::PlanStepInspect {
                text: step.text,
                status: match step.status {
                    PlanStepStatus::Pending => contracts::PlanStepStatusInspect::Pending,
                    PlanStepStatus::InProgress => contracts::PlanStepStatusInspect::InProgress,
                    PlanStepStatus::Completed => contracts::PlanStepStatusInspect::Completed,
                },
            })
            .collect()
    })
}

pub(super) fn subruns(
    entries: Option<Vec<SubrunEntry>>,
) -> Option<Vec<contracts::SubrunEntryInspect>> {
    entries.map(|entries| {
        (entries.into_iter())
            .map(|entry| contracts::SubrunEntryInspect {
                subrun_id: entry.subrun_id,
                title: entry.title,
                state: super::subrun::subrun_state(entry.state),
            })
            .collect()
    })
}
