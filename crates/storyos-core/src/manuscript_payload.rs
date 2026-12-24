//! Versioned stable manuscript Blocks for one Chapter payload.

use crate::{
    AuthorEditConflict, AuthorEditNoEffect, AuthorEditPrimitive, AuthorEditRefusal, AuthorEditUnit,
    CurrentOwnershipFacts, TransitionOutcome, UTF16_COORDINATE_PROFILE,
    replace_checked_utf16_range, utf16_offset_to_byte,
};

pub const MANUSCRIPT_SCHEMA_VERSION: u32 = 1;
pub const COORDINATE_VERSION: u32 = 1;
pub const VERSIONED_PAYLOAD_FORMAT: &str = "storyos.manuscript-payload.v1";
/// The largest stored form of one Chapter, in bytes. The store refuses a larger payload (ADR 0136).
pub const CHAPTER_STORED_MAX_BYTES: usize = 1_048_576;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ManuscriptPayload {
    pub schema_version: u32,
    pub coordinate_version: u32,
    pub blocks: Vec<ManuscriptBlock>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ManuscriptBlock {
    pub manuscript_block_id: String,
    pub block_kind: ManuscriptBlockKind,
    pub text: String,
    // Only a paragraph has a first line. With no value, the paragraph follows the default of the
    // Project (ADR 0126).
    pub first_line: Option<FirstLine>,
}

#[derive(Clone, Debug, Eq, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ManuscriptBlockKind {
    Paragraph,
    Heading,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FirstLine {
    Indented,
    Flush,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ApplyVersionedAuthorEdit {
    pub chapter_id: String,
    pub current_authoritative_revision_id: String,
    pub current_payload: ManuscriptPayload,
    pub expected_authoritative_revision_id: String,
    pub expected_proposal_head_revision_ids: Vec<String>,
    pub current_ownership: CurrentOwnershipFacts,
    pub current_target_ownership: VersionedTargetOwnership,
    pub target_refs: Vec<String>,
    pub observed_ownership_partition: String,
    pub author_edit_units: Vec<AuthorEditUnit>,
}

pub type ApplyVersionedAuthorEditOutcome =
    TransitionOutcome<ManuscriptPayload, AuthorEditNoEffect, AuthorEditConflict, AuthorEditRefusal>;

/// Current reservation facts for one versioned edit target.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum VersionedTargetOwnership {
    Chapter,
}

/// Wrap one legacy UTF-8 Chapter body as one stable paragraph Block.
pub fn upgrade_legacy_manuscript(text: &str, manuscript_block_id: &str) -> ManuscriptPayload {
    ManuscriptPayload {
        schema_version: MANUSCRIPT_SCHEMA_VERSION,
        coordinate_version: COORDINATE_VERSION,
        blocks: vec![ManuscriptBlock {
            manuscript_block_id: manuscript_block_id.to_owned(),
            block_kind: ManuscriptBlockKind::Paragraph,
            text: text.to_owned(),
            first_line: None,
        }],
    }
}

/// The refusal of an Author Edit whose Chapter is not in the Project, or no value when the edit goes to
/// its classification. The deletion of a Chapter keeps its Head, so an edit of an earlier Head keeps
/// the conflict of an earlier base.
pub fn removed_chapter_refusal(
    chapter_removed: bool,
    expected_revision_id: &str,
    current_revision_id: &str,
) -> Option<AuthorEditRefusal> {
    (chapter_removed && expected_revision_id == current_revision_id)
        .then_some(AuthorEditRefusal::TargetMismatch)
}

pub fn apply_versioned_author_edit(
    command: &ApplyVersionedAuthorEdit,
) -> ApplyVersionedAuthorEditOutcome {
    if command.expected_authoritative_revision_id != command.current_authoritative_revision_id {
        return TransitionOutcome::Conflicted(AuthorEditConflict::StaleAuthoritativeHead);
    }
    if command.expected_proposal_head_revision_ids
        != command.current_ownership.proposal_head_revision_ids
    {
        return TransitionOutcome::Conflicted(AuthorEditConflict::ProposalHeadPresent);
    }
    let current_partition = if command
        .current_ownership
        .proposal_head_revision_ids
        .is_empty()
        && command
            .current_ownership
            .unresolved_reservation_refs
            .is_empty()
    {
        "authoritative"
    } else {
        "mixed"
    };
    let owns_target = match command.current_target_ownership {
        VersionedTargetOwnership::Chapter => current_partition == "authoritative",
    };
    if command.observed_ownership_partition != current_partition || !owns_target {
        return TransitionOutcome::Conflicted(AuthorEditConflict::OwnershipChanged);
    }
    if command.target_refs != [format!("manuscript:{}", command.chapter_id)] {
        return TransitionOutcome::Refused(AuthorEditRefusal::TargetMismatch);
    }
    if !payload_is_supported(&command.current_payload) {
        return TransitionOutcome::Refused(AuthorEditRefusal::UnsupportedIntentShape);
    }
    if command.author_edit_units.is_empty() {
        return TransitionOutcome::Refused(AuthorEditRefusal::UnsupportedIntentShape);
    }
    let mut payload = command.current_payload.clone();
    for unit in &command.author_edit_units {
        if unit.selection_snapshot.coordinate_profile != UTF16_COORDINATE_PROFILE {
            return TransitionOutcome::Refused(AuthorEditRefusal::InvalidSelection);
        }
        if let Err(reason) = apply_unit(&mut payload, unit) {
            return TransitionOutcome::Refused(reason);
        }
    }
    if payload == command.current_payload {
        TransitionOutcome::NoEffect(AuthorEditNoEffect::ContentUnchanged)
    } else {
        TransitionOutcome::Applied(payload)
    }
}

/// A Chapter in the stored form, which the store holds (ADR 0136).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StoredChapter {
    pub blocks: Vec<ManuscriptBlock>,
    pub bytes: String,
}

pub type StoredAuthorEditOutcome =
    TransitionOutcome<StoredChapter, AuthorEditNoEffect, AuthorEditConflict, AuthorEditRefusal>;

/// `apply_versioned_author_edit` with the size rule of the store: an applied edit gives its
/// Chapter in the stored form, and a Chapter that the store does not hold is a refusal.
pub fn apply_stored_author_edit(command: &ApplyVersionedAuthorEdit) -> StoredAuthorEditOutcome {
    match apply_versioned_author_edit(command) {
        TransitionOutcome::Applied(payload) => stored_chapter(payload.blocks).map_or(
            TransitionOutcome::Refused(AuthorEditRefusal::ChapterTooLarge),
            TransitionOutcome::Applied,
        ),
        TransitionOutcome::NoEffect(reason) => TransitionOutcome::NoEffect(reason),
        TransitionOutcome::Conflicted(reason) => TransitionOutcome::Conflicted(reason),
        TransitionOutcome::Refused(reason) => TransitionOutcome::Refused(reason),
    }
}

/// The stored form of the Chapter of `blocks`. One paragraph keeps its raw text when the reader
/// cannot take that text as a versioned payload (`parse_versioned_payload`).
pub fn stored_chapter_payload(blocks: &[ManuscriptBlock]) -> String {
    // A paragraph with a first line needs the versioned form: raw text has no place for it.
    let only_plain_paragraphs = blocks.iter().all(|block| {
        block.block_kind == ManuscriptBlockKind::Paragraph && block.first_line.is_none()
    });
    let text = blocks.first().map_or("", |block| block.text.as_str());
    if blocks.len() <= 1 && only_plain_paragraphs && parse_versioned_payload(text).is_none() {
        return text.to_owned();
    }
    serde_json::json!({
        "format": VERSIONED_PAYLOAD_FORMAT,
        "schema_version": 1,
        "coordinate_version": 1,
        "blocks": blocks.iter().map(|block| {
            let mut encoded = serde_json::json!({
                "manuscript_block_id": block.manuscript_block_id,
                "block_kind": match block.block_kind {
                    ManuscriptBlockKind::Paragraph => "paragraph",
                    ManuscriptBlockKind::Heading => "heading",
                },
                "text": block.text,
            });
            // A Block with no first line has no key, so a payload of before ADR 0126 keeps its bytes.
            if let Some(first_line) = block.first_line {
                encoded["first_line"] = serde_json::json!(first_line_text(first_line));
            }
            encoded
        }).collect::<Vec<_>>(),
    })
    .to_string()
}

/// The stored text of a first line, in a payload and in the default of a Project (ADR 0126).
pub fn first_line_text(first_line: FirstLine) -> &'static str {
    match first_line {
        FirstLine::Indented => "indented",
        FirstLine::Flush => "flush",
    }
}

pub fn first_line_from_text(text: &str) -> Option<FirstLine> {
    match text {
        "indented" => Some(FirstLine::Indented),
        "flush" => Some(FirstLine::Flush),
        _ => None,
    }
}

/// The Chapter of `blocks` in its stored form, or `None` when the store does not hold it
/// (ADR 0136). This is the one size rule of the Author Edit and the Acceptance: it encodes the
/// Chapter one time, with the real length of each text and each Block identity.
pub fn stored_chapter(blocks: Vec<ManuscriptBlock>) -> Option<StoredChapter> {
    let bytes = held_by_store(stored_chapter_payload(&blocks))?;
    Some(StoredChapter { blocks, bytes })
}

/// `bytes`, or `None` when the store does not hold a Chapter of that stored form.
pub fn held_by_store(bytes: String) -> Option<String> {
    (bytes.len() <= CHAPTER_STORED_MAX_BYTES).then_some(bytes)
}

/// The Blocks of a versioned payload, or `None` when `body` is not one.
pub fn parse_versioned_payload(body: &str) -> Option<Vec<ManuscriptBlock>> {
    let value: serde_json::Value = serde_json::from_str(body).ok()?;
    if value.get("format")?.as_str()? != VERSIONED_PAYLOAD_FORMAT {
        return None;
    }
    if value.get("schema_version")?.as_u64()? != 1
        || value.get("coordinate_version")?.as_u64()? != 1
    {
        return None;
    }
    let encoded = value.get("blocks")?.as_array()?;
    let mut blocks = Vec::with_capacity(encoded.len());
    for block in encoded {
        let kind = match block.get("block_kind")?.as_str()? {
            "paragraph" => ManuscriptBlockKind::Paragraph,
            "heading" => ManuscriptBlockKind::Heading,
            _ => return None,
        };
        // The reader takes each text that it took before ADR 0126: a first line that is not a
        // known value on a paragraph reads as no value.
        let first_line = block
            .get("first_line")
            .and_then(serde_json::Value::as_str)
            .and_then(first_line_from_text)
            .filter(|_| kind == ManuscriptBlockKind::Paragraph);
        blocks.push(ManuscriptBlock {
            manuscript_block_id: block.get("manuscript_block_id")?.as_str()?.to_owned(),
            block_kind: kind,
            text: block.get("text")?.as_str()?.to_owned(),
            first_line,
        });
    }
    Some(blocks)
}

/// Flatten current Block texts for the Chapter body wire field.
pub fn chapter_display_body(blocks: &[ManuscriptBlock]) -> String {
    blocks
        .iter()
        .map(|block| block.text.as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

fn payload_is_supported(payload: &ManuscriptPayload) -> bool {
    if payload.schema_version != MANUSCRIPT_SCHEMA_VERSION
        || payload.coordinate_version != COORDINATE_VERSION
        || payload.blocks.is_empty()
    {
        return false;
    }
    let mut ids: Vec<&str> = payload
        .blocks
        .iter()
        .map(|block| block.manuscript_block_id.as_str())
        .collect();
    ids.sort_unstable();
    ids.windows(2).all(|pair| pair[0] != pair[1])
}

fn apply_unit(
    payload: &mut ManuscriptPayload,
    unit: &AuthorEditUnit,
) -> Result<(), AuthorEditRefusal> {
    if unit.normalized_primitives.is_empty() {
        return Err(AuthorEditRefusal::UnsupportedIntentShape);
    }
    let replace_count = unit
        .normalized_primitives
        .iter()
        .filter(|primitive| matches!(primitive, AuthorEditPrimitive::ReplaceBlockSelection { .. }))
        .count();
    if replace_count >= 2
        && unit
            .normalized_primitives
            .iter()
            .all(|primitive| matches!(primitive, AuthorEditPrimitive::ReplaceBlockSelection { .. }))
    {
        return Err(AuthorEditRefusal::UnsupportedIntentShape);
    }
    if unit.normalized_primitives.len() > 1
        && unit.selection_snapshot.from > unit.selection_snapshot.to
    {
        return Err(AuthorEditRefusal::InvalidSelection);
    }
    for primitive in &unit.normalized_primitives {
        let snapshot = if unit.normalized_primitives.len() == 1 {
            Some(&unit.selection_snapshot)
        } else {
            None
        };
        apply_primitive(payload, primitive, snapshot)?;
    }
    Ok(())
}

fn apply_primitive(
    payload: &mut ManuscriptPayload,
    primitive: &AuthorEditPrimitive,
    snapshot: Option<&crate::SelectionSnapshot>,
) -> Result<(), AuthorEditRefusal> {
    match primitive {
        AuthorEditPrimitive::ReplaceBlockSelection {
            manuscript_block_id,
            from,
            to,
            text,
        } => {
            if let Some(snapshot) = snapshot
                && (snapshot.from != *from || snapshot.to != *to)
            {
                return Err(AuthorEditRefusal::InvalidSelection);
            }
            let Some(block) = payload
                .blocks
                .iter_mut()
                .find(|block| block.manuscript_block_id == *manuscript_block_id)
            else {
                return Err(AuthorEditRefusal::InvalidSelection);
            };
            replace_checked_utf16_range(&mut block.text, *from, *to, text)
        }
        AuthorEditPrimitive::SplitBlock {
            manuscript_block_id,
            offset,
            new_manuscript_block_id,
        } => {
            if let Some(snapshot) = snapshot
                && (snapshot.from != *offset || snapshot.to != *offset)
            {
                return Err(AuthorEditRefusal::InvalidSelection);
            }
            split_block(
                payload,
                manuscript_block_id,
                *offset,
                new_manuscript_block_id,
            )
        }
        AuthorEditPrimitive::JoinBlocks {
            left_manuscript_block_id,
            right_manuscript_block_id,
        } => join_blocks(
            payload,
            left_manuscript_block_id,
            right_manuscript_block_id,
            snapshot,
        ),
        AuthorEditPrimitive::MoveBlock {
            manuscript_block_id,
            to_index,
        } => move_block(payload, manuscript_block_id, *to_index),
        AuthorEditPrimitive::RetypeBlock {
            manuscript_block_id,
            block_kind,
        } => retype_block(payload, manuscript_block_id, block_kind),
        AuthorEditPrimitive::SetFirstLine {
            manuscript_block_id,
            first_line,
        } => set_first_line(payload, manuscript_block_id, *first_line),
        AuthorEditPrimitive::ReplaceSelection { .. } => {
            Err(AuthorEditRefusal::UnsupportedIntentShape)
        }
    }
}

fn split_block(
    payload: &mut ManuscriptPayload,
    manuscript_block_id: &str,
    offset: u32,
    new_manuscript_block_id: &str,
) -> Result<(), AuthorEditRefusal> {
    if new_manuscript_block_id == manuscript_block_id
        || payload
            .blocks
            .iter()
            .any(|block| block.manuscript_block_id == new_manuscript_block_id)
    {
        return Err(AuthorEditRefusal::InvalidSelection);
    }
    let Some(index) = payload
        .blocks
        .iter()
        .position(|block| block.manuscript_block_id == manuscript_block_id)
    else {
        return Err(AuthorEditRefusal::InvalidSelection);
    };
    let Some(byte) = utf16_offset_to_byte(&payload.blocks[index].text, offset) else {
        return Err(AuthorEditRefusal::InvalidSelection);
    };
    // The new Block gets only the text after the offset, and the Block keeps no capacity of that text (ADR 0136).
    let right_text = payload.blocks[index].text.split_off(byte);
    payload.blocks[index].text.shrink_to_fit();
    payload.blocks.insert(
        index + 1,
        ManuscriptBlock {
            manuscript_block_id: new_manuscript_block_id.to_owned(),
            block_kind: ManuscriptBlockKind::Paragraph,
            text: right_text,
            first_line: None,
        },
    );
    Ok(())
}

fn join_blocks(
    payload: &mut ManuscriptPayload,
    left_manuscript_block_id: &str,
    right_manuscript_block_id: &str,
    snapshot: Option<&crate::SelectionSnapshot>,
) -> Result<(), AuthorEditRefusal> {
    let Some(left_index) = payload
        .blocks
        .iter()
        .position(|block| block.manuscript_block_id == left_manuscript_block_id)
    else {
        return Err(AuthorEditRefusal::InvalidSelection);
    };
    let Some(right_index) = payload
        .blocks
        .iter()
        .position(|block| block.manuscript_block_id == right_manuscript_block_id)
    else {
        return Err(AuthorEditRefusal::InvalidSelection);
    };
    if right_index != left_index + 1 {
        return Err(AuthorEditRefusal::InvalidSelection);
    }
    // Only the snapshot of a unit of one join reads the length of the left Block (ADR 0136).
    if let Some(snapshot) = snapshot {
        let left_utf16 = payload.blocks[left_index].text.encode_utf16().count() as u32;
        if snapshot.from != left_utf16 || snapshot.to != left_utf16 {
            return Err(AuthorEditRefusal::InvalidSelection);
        }
    }
    let right_text = payload.blocks[right_index].text.clone();
    payload.blocks[left_index].text.push_str(&right_text);
    payload.blocks.remove(right_index);
    Ok(())
}

fn move_block(
    payload: &mut ManuscriptPayload,
    manuscript_block_id: &str,
    to_index: u32,
) -> Result<(), AuthorEditRefusal> {
    let to_index = to_index as usize;
    let Some(from_index) = payload
        .blocks
        .iter()
        .position(|block| block.manuscript_block_id == manuscript_block_id)
    else {
        return Err(AuthorEditRefusal::InvalidSelection);
    };
    if to_index >= payload.blocks.len() {
        return Err(AuthorEditRefusal::InvalidSelection);
    }
    if from_index == to_index {
        return Ok(());
    }
    let block = payload.blocks.remove(from_index);
    payload.blocks.insert(to_index, block);
    Ok(())
}

fn retype_block(
    payload: &mut ManuscriptPayload,
    manuscript_block_id: &str,
    block_kind: &ManuscriptBlockKind,
) -> Result<(), AuthorEditRefusal> {
    let Some(block) = payload
        .blocks
        .iter_mut()
        .find(|block| block.manuscript_block_id == manuscript_block_id)
    else {
        return Err(AuthorEditRefusal::InvalidSelection);
    };
    if block.block_kind != *block_kind {
        // A paragraph that becomes a small heading loses its first line, and a paragraph that
        // comes back follows the default of the Project.
        block.first_line = None;
    }
    block.block_kind = block_kind.clone();
    Ok(())
}

fn set_first_line(
    payload: &mut ManuscriptPayload,
    manuscript_block_id: &str,
    first_line: Option<FirstLine>,
) -> Result<(), AuthorEditRefusal> {
    let Some(block) = payload.blocks.iter_mut().find(|block| {
        block.manuscript_block_id == manuscript_block_id
            && block.block_kind == ManuscriptBlockKind::Paragraph
    }) else {
        return Err(AuthorEditRefusal::InvalidSelection);
    };
    block.first_line = first_line;
    Ok(())
}
