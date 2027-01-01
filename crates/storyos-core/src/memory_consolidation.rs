//! The input and the outcome of a consolidation pass (ADR 0094): the Context
//! Assembly of its one RunStep from the facts that the store loads, the outcomes, and
//! the outcome of a pass whose Run ends with no settled output call.

use crate::assemble_context::{
    CONTEXT_ITEM_TOKEN_LIMIT, ConsideredSource, ContextCause, ContextPurpose, ContextSourceClass,
    ContextSufficiency, CurrentPassageAssemblyRecord, DestinationIo, HostControlRecord,
    InstructionBindingInput, ManifestCommit, OperationRequirementRecord, ProjectionMode,
    SelectedProjection, TOKEN_COUNTING_ALGORITHM_REVISION, TOKEN_COUNTING_PROFILE_REVISION,
    count_context_item_tokens,
};
use crate::{
    CaptureRefusal, CaptureRunEnd, GrantScope, MemoryDeleteMark, MemoryEntryOrigin,
    MemoryEntryType, MemorySourceReference, PassMemoryEntry, canonical_json,
};

/// The most RunSteps of one pass: the pass sends one request (ADR 0094).
pub const MEMORY_CONSOLIDATION_MAX_RUN_STEPS: u64 = 1;

/// Decides the start of a pass with the admission rule of a capture (S7-D3b). The Project has a
/// current Model Use Binding, and its assistance is available. The scope of the grant names the
/// Purpose `memory_consolidation`.
pub fn admit_memory_consolidation(
    binding: bool,
    assistance_available: bool,
    grant_scope: Option<&str>,
) -> Result<(), CaptureRefusal> {
    admit_background_purpose(
        ContextPurpose::MemoryConsolidation,
        binding,
        assistance_available,
        grant_scope,
    )
}

/// The admission rule of a background pass of `purpose`: a current Model Use Binding, an
/// available assistance, and a grant scope that names `purpose`.
pub(crate) fn admit_background_purpose(
    purpose: ContextPurpose,
    binding: bool,
    assistance_available: bool,
    grant_scope: Option<&str>,
) -> Result<(), CaptureRefusal> {
    if !binding {
        return Err(CaptureRefusal::NoModelUseBinding);
    }
    if !assistance_available {
        return Err(CaptureRefusal::AssistanceUnavailable);
    }
    let granted = grant_scope
        .and_then(GrantScope::parse)
        .is_some_and(|scope| scope.names_purpose(purpose));
    match granted {
        true => Ok(()),
        false => Err(CaptureRefusal::PurposeNotGranted),
    }
}

/// One observation of the input of a pass. Its number in the input is its position, from 1.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PassObservation {
    pub entry_type: MemoryEntryType,
    pub title: String,
    pub text: String,
    pub source: MemorySourceReference,
    /// The refusal label of an observation that returned after a refused operation (ADR 0094).
    pub refused: Option<String>,
}

impl PassObservation {
    /// The origin of an entry that the observation creates.
    pub fn origin(&self) -> MemoryEntryOrigin {
        match self.source {
            MemorySourceReference::Conversation { .. } => MemoryEntryOrigin::Conversation,
            MemorySourceReference::Chapter { .. } => MemoryEntryOrigin::Chapter,
        }
    }
}

/// One conflict observation of a pass (ADR 0094): the number of an entry of the author,
/// the reason, and the source of its capture. It is not in the request of the pass, and the Host
/// makes it a flag.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PassConflict {
    pub entry: u64,
    pub reason: String,
    pub source: MemorySourceReference,
}

/// The identities and the input of the one RunStep of a pass.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MemoryConsolidationAssembly<'a> {
    pub operation_requirement_id: String,
    pub run_id: String,
    pub owner_user_id: String,
    pub project_id: String,
    pub destination_identity: String,
    /// The Memory revision that the pass pinned.
    pub memory_revision: u64,
    /// Each current entry at that revision, with the time of its last change.
    pub entries: &'a [(PassMemoryEntry, String)],
    /// The numbers of the entries with the mark `unused` (S7-D4b).
    pub unused: &'a [u64],
    /// Each observation that waits, the oldest first.
    pub observations: &'a [PassObservation],
    /// The marks of the entries that the author deleted, newest first.
    pub marks: &'a [MemoryDeleteMark],
}

/// The Context Assembly of a pass: the Purpose `memory_consolidation`, the cause
/// `host_schedule`, the current entries as `memory_entries` items, the observations as
/// `memory_observations` items, and then the `memory_delete_marks` item of S7-D3d. Each line is
/// one JSON object, and each item holds the lines that fit the Context item limit (ADR 0052), so
/// a large set is more than one item. The line of an entry with the mark `unused` has the key
/// `unused`, and the line of an observation that returned has the key `refused`.
pub fn assemble_memory_consolidation_context(
    input: &MemoryConsolidationAssembly<'_>,
) -> CurrentPassageAssemblyRecord {
    let entry_lines = input.entries.iter().map(|(pass_entry, changed_at)| {
        let entry = &pass_entry.entry;
        let mut line = serde_json::json!({
            "id": entry.number,
            "type": entry.entry_type.as_str(),
            "title": entry.title,
            "description": entry.description,
            "text": entry.text,
            "origin": pass_entry.origin.as_str(),
            "changed_at": changed_at,
        });
        // The pass changes only the text after the text of the author (ADR 0171).
        if let Some(author_text) = &entry.author_text
            && pass_entry.origin != MemoryEntryOrigin::AuthorRequest
        {
            line["author_text"] = serde_json::json!(author_text);
            line["text"] = serde_json::json!(crate::memory_operation_decision::added_text(
                author_text,
                &entry.text
            ));
        }
        if input.unused.contains(&entry.number) {
            line["unused"] = serde_json::Value::Bool(true);
        }
        canonical_json(&line)
    });
    let observation_lines = (1_u64..).zip(input.observations).map(|(number, item)| {
        let mut line = serde_json::json!({
            "observation": number,
            "type": item.entry_type.as_str(),
            "title": item.title,
            "text": item.text,
            "source": item.source,
        });
        if let Some(label) = &item.refused {
            line["refused"] = serde_json::json!(label);
        }
        canonical_json(&line)
    });
    let selected: Vec<SelectedProjection> = items(ContextSourceClass::MemoryEntries, entry_lines)
        .chain(items(
            ContextSourceClass::MemoryObservations,
            observation_lines,
        ))
        .collect();
    let mut record = CurrentPassageAssemblyRecord {
        operation_requirement: OperationRequirementRecord {
            operation_requirement_id: input.operation_requirement_id.clone(),
            input_snapshot_id: input.operation_requirement_id.clone(),
            run_id: input.run_id.clone(),
            owner_user_id: input.owner_user_id.clone(),
            project_id: input.project_id.clone(),
            purpose: ContextPurpose::MemoryConsolidation,
            cause: ContextCause::HostSchedule,
            chapter_id: None,
            chapter_revision_id: None,
            proposal_target_block_ids: None,
            passage_targets: None,
            candidate_target: None,
            open_candidates: None,
            selection_references: None,
            ordinary_resolution: None,
            tool_results: None,
            earlier_author_messages: None,
            earlier_turns: None,
            skill_requirements: None,
            skill_catalog: None,
            memory_revision: Some(input.memory_revision),
            changed_chapters: Vec::new(),
            continued_changed_chapters: Vec::new(),
            limited_blocks: Vec::new(),
            writing_scope: None,
            instruction: InstructionBindingInput::Absent,
            destination_identity: input.destination_identity.clone(),
            item_token_limit: CONTEXT_ITEM_TOKEN_LIMIT,
            token_counting_profile_revision: TOKEN_COUNTING_PROFILE_REVISION.to_owned(),
        },
        sufficiency: ContextSufficiency::Complete,
        considered: selected
            .iter()
            .map(|item| ConsideredSource {
                source_class: item.source_class,
                source_version: item.source_version.clone(),
                token_count: item.token_count,
                eligible: true,
            })
            .collect(),
        selected,
        rejected: Vec::new(),
        host_control: HostControlRecord {
            distinct_from_destination: true,
            destination_visible: false,
        },
        token_counting_profile_revision: TOKEN_COUNTING_PROFILE_REVISION.to_owned(),
        token_counting_algorithm_revision: TOKEN_COUNTING_ALGORITHM_REVISION.to_owned(),
        manifests: ManifestCommit {
            assembly: true,
            destination_and_outbound: false,
        },
        destination_io: DestinationIo::None,
    };
    crate::assemble_memory_delete_marks(&mut record, input.marks);
    record
}

/// The count of the oldest observations of `input` that the pass takes (ADR 0094). It is
/// the largest count whose expected input (ADR 0056) stays below the window after the output
/// bound of the binding. The other observations wait for the next pass. A binding with no known
/// window or output bound gives no limit, so the pass takes each observation.
pub fn pass_observation_count(
    input: &MemoryConsolidationAssembly<'_>,
    model_registration_revision: &str,
    budget_bounds: &str,
) -> usize {
    let fits = |count: usize| {
        let record = assemble_memory_consolidation_context(&MemoryConsolidationAssembly {
            observations: &input.observations[..count],
            ..input.clone()
        });
        // The first request of a pass has no function output, so it sends no call.
        !crate::later_request_too_long(
            model_registration_revision,
            budget_bounds,
            &record,
            &[],
            &[],
        )
    };
    // The expected input grows with the count, so a binary search finds the largest count.
    let (mut low, mut high) = (0, input.observations.len());
    while low < high {
        let middle = low + (high - low).div_ceil(2);
        match fits(middle) {
            true => low = middle,
            false => high = middle - 1,
        }
    }
    low
}

/// The items of `lines` in order: each item holds the next lines while its text fits the Context
/// item limit. A line is an entry or an observation, so one line fits the limit.
fn items(
    source_class: ContextSourceClass,
    lines: impl Iterator<Item = String>,
) -> impl Iterator<Item = SelectedProjection> {
    let mut texts: Vec<String> = Vec::new();
    for line in lines {
        match texts.last_mut() {
            Some(text)
                if count_context_item_tokens(&format!("{text}\n{line}"))
                    <= CONTEXT_ITEM_TOKEN_LIMIT =>
            {
                text.push('\n');
                text.push_str(&line);
            }
            _ => texts.push(line),
        }
    }
    texts.into_iter().map(move |content| SelectedProjection {
        source_class,
        source_version: format!("sha256:{}", crate::hex_sha256(content.as_bytes())),
        projection_mode: ProjectionMode::ExactRequired,
        token_count: count_context_item_tokens(&content),
        content,
    })
}

/// The stored result of one operation of a pass row, in the form that the settlement writes.
#[derive(Clone, Debug, serde::Deserialize, Eq, PartialEq)]
pub struct PassOperationResult {
    operation: StoredOperation,
    result: String,
    refusal: Option<String>,
}

#[derive(Clone, Debug, serde::Deserialize, Eq, PartialEq)]
struct StoredOperation {
    observations: Vec<i64>,
}

/// The refusal label that returns the observation `number` of a pass to one more pass (ADR 0094):
/// the label of the first refused operation that names it. `None`: no refused
/// operation names it, or an applied operation names it.
pub fn observation_return_refusal(results: &[PassOperationResult], number: u64) -> Option<&str> {
    let names = |item: &&PassOperationResult| {
        (item.operation.observations.iter()).any(|named| u64::try_from(*named) == Ok(number))
    };
    let mut named = results.iter().filter(names);
    if named.clone().any(|item| item.result == "applied") {
        return None;
    }
    named.find_map(|item| item.refusal.as_deref())
}

/// True when the observation `number` of a pass stays `waiting` at the settlement of the pass (ADR
/// 0094): a refused operation of the pass names it, no applied operation of the pass
/// names it, and no refused operation of an earlier pass names it (`refused_earlier`).
pub fn observation_returns(
    results: &[PassOperationResult],
    number: u64,
    refused_earlier: bool,
) -> bool {
    !refused_earlier && observation_return_refusal(results, number).is_some()
}

/// The outcome of a pass (ADR 0094).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ConsolidationOutcome {
    /// One or more operations applied.
    Applied,
    /// The settled list applied no operation.
    NoOperation,
    /// The Memory revision at the settlement is not the pinned revision, so nothing applied.
    Stale,
}

impl ConsolidationOutcome {
    /// The persisted name of the outcome, for `memory_consolidation_passes.outcome`.
    pub fn label(self) -> &'static str {
        match self {
            Self::Applied => "applied",
            Self::NoOperation => "no_operation",
            Self::Stale => "stale",
        }
    }
}

/// The failure reason of a running pass from the facts of its Run. `None`: the pass
/// continues. A pass that ends with no settled `apply_memory_operations` call fails, and it
/// applies nothing.
pub fn consolidation_failure(end: CaptureRunEnd<'_>) -> Option<&str> {
    match end {
        // The one RunStep ended with no call, or with a call that the Host refused.
        CaptureRunEnd::LastRunStepEnded
        | CaptureRunEnd::Status {
            status: "completed",
            ..
        } => Some("no_operation_call"),
        CaptureRunEnd::Status {
            status: "queued" | "claimed",
            ..
        } => None,
        CaptureRunEnd::Status { status, reason } => Some(reason.unwrap_or(status)),
    }
}

#[cfg(test)]
#[path = "memory_consolidation_tests.rs"]
mod tests;
