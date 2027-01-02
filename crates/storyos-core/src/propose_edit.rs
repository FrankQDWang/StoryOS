//! The Host Tool `propose_edit` (ADR 0091): its arguments, the prose change
//! validation of one call (ADR 0071), and the screen of the calls of one
//! batch against the earlier calls of the Run. `propose_replacement` has the same screen, so one Run
//! makes one of the two changes (ADR 0170).

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    CallValidationRefusal, DeclaredLocation, LocationRefusal, NativeStreamItem,
    ProseChangeCandidate, ProseChangeRefusal, RefusedToolCall, RequestedToolCall, SnapshotTool,
    ToolCallBatch, ToolIntake, prose_change_refusal,
};

/// The Host can refuse this many `propose_edit` and `propose_replacement` calls of one Run before it
/// refuses each later call.
pub const MAX_REFUSED_PROPOSE_EDIT_CALLS: usize = 3;

/// The ToolSpecs of the two Tools that propose a change of the manuscript.
pub const CHANGE_SPEC_REVISIONS: [&str; 2] = [
    crate::PROPOSE_EDIT_TOOL_SPEC.revision,
    crate::PROPOSE_REPLACEMENT_TOOL_SPEC.revision,
];

/// The result of a call that opened a Proposal. It holds no manuscript text.
pub const PROPOSAL_WAITS_RESULT: &str = "StoryOS opened the Proposal of this change, and the Proposal waits for the decision of the \
     author.";

/// One block change of a `propose_edit` call.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct BlockChange {
    pub block_id: String,
    pub candidate_text: String,
    pub explanation: String,
}

/// The arguments of one `propose_edit` call: the content of the prose change reply.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ProposedEdit {
    pub summary: String,
    pub changes: Vec<BlockChange>,
}

/// The changes of one valid call.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ValidatedEdit {
    pub candidates: Vec<ProseChangeCandidate>,
    /// The blocks of the changes that are no candidate, because the author has nothing to decide there.
    pub refused: Vec<(String, LocationRefusal)>,
}

impl ProposedEdit {
    /// The prose changes of the call against the declared targets, when the prose change
    /// validation accepts them. A block that is not a target keeps an empty base, so the
    /// validation refuses it. The candidates have no empty lines, and the arguments keep them.
    pub fn validate(
        &self,
        targets: &[DeclaredLocation],
    ) -> Result<ValidatedEdit, ProposeEditRefusal> {
        let candidates: Vec<ProseChangeCandidate> = self
            .changes
            .iter()
            .map(|change| {
                let target = targets
                    .iter()
                    .find(|target| target.block_id == change.block_id);
                ProseChangeCandidate {
                    chapter_id: target
                        .map(|target| target.chapter_id.clone())
                        .unwrap_or_default(),
                    manuscript_block_id: change.block_id.clone(),
                    base_authoritative_revision_id: target
                        .map(|target| target.base_revision_id.clone())
                        .unwrap_or_default(),
                    candidate_text: crate::accept_proposal::without_empty_lines(
                        &change.candidate_text,
                    ),
                    explanation: change.explanation.clone(),
                }
            })
            .collect();
        // PostgreSQL refuses U+0000 in `text` and `jsonb`.
        if std::iter::once(&self.summary)
            .chain(self.changes.iter().flat_map(|change| {
                [
                    &change.block_id,
                    &change.candidate_text,
                    &change.explanation,
                ]
            }))
            .any(|text| text.contains('\0'))
        {
            return Err(ProposeEditRefusal::NulCharacter);
        }
        if let Some(refusal) = prose_change_refusal(targets, &candidates) {
            return Err(ProposeEditRefusal::Validation(refusal));
        }
        let changes_nothing = |candidate: &ProseChangeCandidate| {
            targets.iter().any(|target| {
                target.block_id == candidate.manuscript_block_id
                    && target.stays_as_it_is(&candidate.candidate_text)
            })
        };
        let (same, candidates): (Vec<_>, Vec<_>) =
            candidates.into_iter().partition(changes_nothing);
        if candidates.is_empty() {
            return Err(ProposeEditRefusal::Validation(ProseChangeRefusal::SameText));
        }
        let refused = (same.into_iter())
            .map(|change| (change.manuscript_block_id, LocationRefusal::SameText))
            .collect();
        Ok(ValidatedEdit {
            candidates,
            refused,
        })
    }

    pub fn arguments(&self) -> Value {
        json!({ "summary": self.summary, "changes": self.changes })
    }
}

/// The strict JSON Schema of the arguments.
pub fn propose_edit_parameters() -> Value {
    let text = |description: &str| json!({ "type": "string", "description": description });
    json!({
        "type": "object",
        "properties": {
            "summary": text("One sentence that tells the author what the change does."),
            "changes": {
                "type": "array",
                "description": "One item for each changed block.",
                "items": {
                    "type": "object",
                    "properties": {
                        "block_id": text("The block_id of one block that you change."),
                        "candidate_text": text(
                            "The complete new text of the block. An empty text removes the \
                             block, and line feeds add paragraphs after the block.",
                        ),
                        "explanation": text("Why the change answers the author request."),
                    },
                    "required": ["block_id", "candidate_text", "explanation"],
                    "additionalProperties": false,
                },
            },
        },
        "required": ["summary", "changes"],
        "additionalProperties": false,
    })
}

/// Why the Host refused one `propose_edit` call. The model reads the reason as the call result.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProposeEditRefusal {
    Validation(ProseChangeRefusal),
    NulCharacter,
    /// An earlier call of one of the two Tools in the same response.
    SecondInResponse,
    /// The Run already opened a Proposal or proposed a replacement.
    AfterProposal,
    /// The validation refused `MAX_REFUSED_PROPOSE_EDIT_CALLS` calls of the Run.
    Limit,
    /// A block changed or a Proposal holds it, so the opening opened no Proposal.
    NotOpened,
    /// The author changed or decided each open suggestion of the call after the model read it. The
    /// next RunStep reads the current text of each one that is still open (ADR 0085).
    StaleCandidate,
    /// The text of a paragraph of the call changed after the model read it, in the Run or in an earlier Run
    /// whose response the Run continues (ADR 0173).
    ChangedBlock,
}

impl ProposeEditRefusal {
    /// The stable label for the `refusal` of the ToolCall row, and the reason for the result.
    fn parts(self) -> (&'static str, &'static str) {
        use ProseChangeRefusal as Rule;
        match self {
            Self::Validation(Rule::NoChange) => ("no_change", "it has no block change"),
            Self::Validation(Rule::SameText) => (
                "same_text",
                "each change gives its block the text that the block has now",
            ),
            Self::Validation(Rule::Targets) => (
                "targets",
                "the targets of this request cannot take a change",
            ),
            Self::Validation(Rule::RepeatedBlock) => {
                ("repeated_block", "it changes one block more than one time")
            }
            // The open set has each Block of the last Revision of each Chapter that the Run got
            // (ADR 0117), so a Block outside it is one that the model did not read.
            Self::Validation(Rule::UndeclaredBlock) => (
                "unread_block",
                "it names a block that is not in the last text of its Chapter that this Run got",
            ),
            Self::Validation(Rule::EmptyExplanation) => {
                ("empty_explanation", "a block change has no explanation")
            }
            Self::Validation(Rule::OversizedText) => (
                "oversized_text",
                "a text is longer than the limit of one context item",
            ),
            Self::NulCharacter => ("nul_character", "one of its texts has the character U+0000"),
            Self::SecondInResponse => (
                "second_in_response",
                "one response can make only one call of propose_edit or propose_replacement",
            ),
            Self::AfterProposal => (
                "after_proposal",
                "this Run already proposed a change that waits for the decision of the author",
            ),
            Self::Limit => ("refusal_limit", ""),
            Self::NotOpened => ("not_opened", "a block changed or another Proposal holds it"),
            Self::StaleCandidate => (
                "stale_candidate",
                "the open suggestion changed after this request read it",
            ),
            Self::ChangedBlock => (
                "changed_head",
                "it names a paragraph whose text changed after you read it in this conversation",
            ),
        }
    }

    pub fn label(self) -> &'static str {
        self.parts().0
    }

    /// The result of the refused call in one sentence.
    pub fn result_text(self) -> String {
        match self {
            Self::Limit => format!(
                "The Host refused this call because this Run already has \
                 {MAX_REFUSED_PROPOSE_EDIT_CALLS} refused calls of propose_edit or propose_replacement. Write the final answer as text and \
                 call finish in the same response: tell the author that you could not make the change."
            ),
            Self::Validation(ProseChangeRefusal::UndeclaredBlock) => format!(
                "The Host refused this call because {}, so no Proposal opened. Read that Chapter \
                 with read_chapter first, and then name its blocks.",
                self.parts().1
            ),
            Self::AfterProposal => format!(
                "The Host refused this call because {}, so no Proposal opened. The author can ask \
                 for a new version in the next message, with no decision first, so do not tell \
                 the author to reject it.",
                self.parts().1
            ),
            Self::Validation(_)
            | Self::NulCharacter
            | Self::SecondInResponse
            | Self::NotOpened
            | Self::StaleCandidate
            | Self::ChangedBlock => format!(
                "The Host refused this call because {}, so no Proposal opened.",
                self.parts().1
            ),
        }
    }
}

/// The result of a call that the Host refused with `refusal`, because the text or the open suggestion
/// of each paragraph of `changed` is not the one that the model read last. A paragraph is the address
/// of its Chapter and its number. A read of only these paragraphs gives the model what the next call
/// needs (ADR 0117). With none, the result has only the reason.
pub fn changed_paragraphs_result(refusal: ProposeEditRefusal, changed: &[(i64, usize)]) -> String {
    let reason = refusal.result_text();
    if changed.is_empty() {
        return reason;
    }
    let named: Vec<String> = (changed.iter())
        .map(|(chapter, block)| format!("Chapter {chapter}, block {block}"))
        .collect();
    format!(
        "{reason} Read these blocks again with read_chapter: {}. Then make this call again \
         with all its changes, and write the changes of these blocks on their current text.",
        named.join("; ")
    )
}

/// The earlier `propose_edit` and `propose_replacement` calls of the Run.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ProposeEditHistory {
    pub refused: usize,
    /// The Host accepted a call of the Run.
    pub proposal_open: bool,
}

/// Refuses each `propose_edit` call of the batch that the limits or the prose change validation
/// against `targets` refuse, and each `propose_replacement` call that the limits refuse. Each refused call adds to the refusals of the Run in response order,
/// and above the limit each call gets the refusal of the limit. A refused call keeps the
/// arguments text of its item in `items`. The other members stay as they are.
pub fn screen_proposed_edits(
    batch: ToolCallBatch,
    items: &[NativeStreamItem],
    targets: &[DeclaredLocation],
    history: ProposeEditHistory,
) -> ToolCallBatch {
    let ToolCallBatch::Valid(calls) = batch else {
        return batch;
    };
    let mut refused = history.refused;
    let mut earlier = false;
    let calls = calls
        .into_iter()
        .map(|call| {
            let (refusal, tool, arguments_text) = match call {
                RequestedToolCall::Refused(mut call)
                    if (call.tool.as_ref()).is_some_and(|tool| {
                        CHANGE_SPEC_REVISIONS.contains(&&*tool.spec_revision)
                    }) =>
                {
                    earlier = true;
                    if refused >= MAX_REFUSED_PROPOSE_EDIT_CALLS {
                        call.refusal =
                            CallValidationRefusal::ProposeEdit(ProposeEditRefusal::Limit);
                    }
                    refused += 1;
                    return RequestedToolCall::Refused(call);
                }
                RequestedToolCall::Validated(validated) => {
                    let edit = if let ToolIntake::ProposeEdit(edit) = &validated.intake {
                        Some(edit)
                    } else if matches!(validated.intake, ToolIntake::ProposeReplacement(_)) {
                        None
                    } else {
                        return RequestedToolCall::Validated(validated);
                    };
                    let refusal = if refused >= MAX_REFUSED_PROPOSE_EDIT_CALLS {
                        Some(ProposeEditRefusal::Limit)
                    } else if history.proposal_open {
                        Some(ProposeEditRefusal::AfterProposal)
                    } else if earlier {
                        Some(ProposeEditRefusal::SecondInResponse)
                    } else {
                        // The manuscript at the time of the call decides a replacement.
                        edit.and_then(|edit| edit.validate(targets).err())
                    };
                    earlier = true;
                    let Some(refusal) = refusal else {
                        return RequestedToolCall::Validated(validated);
                    };
                    refused += 1;
                    let arguments_text = items
                        .iter()
                        .find(|item| item.call_id.as_deref() == Some(&validated.call_id))
                        .and_then(|item| item.arguments.clone())
                        .unwrap_or_default();
                    (refusal, validated, arguments_text)
                }
                other @ RequestedToolCall::Refused(_) => return other,
            };
            RequestedToolCall::Refused(RefusedToolCall {
                arguments_text,
                tool: Some(SnapshotTool {
                    name: tool.name.clone(),
                    registration_id: tool.registration_id,
                    registration_revision: tool.registration_revision,
                    spec_revision: tool.spec_revision,
                }),
                call_id: tool.call_id,
                name: tool.name,
                refusal: CallValidationRefusal::ProposeEdit(refusal),
            })
        })
        .collect();
    ToolCallBatch::Valid(calls)
}

#[cfg(test)]
#[path = "propose_edit_tests.rs"]
mod tests;
