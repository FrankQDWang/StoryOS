use super::{
    UpdateMemoryEntry, UpdateMemoryEntryConflict, UpdateMemoryEntryRefusal, update_memory_entry,
};
use crate::{
    CurrentMemoryEntry, LastMemoryVersion, MEMORY_DESCRIPTION_MAX_CHARS, MemoryEntryState,
    MemoryEntryType, TransitionOutcome,
};

/// A change of the entry 3, of the type `entry_type`, whose last version is `version` in `state`.
fn update(version: u64, state: MemoryEntryState, entry_type: MemoryEntryType) -> UpdateMemoryEntry {
    let entry = CurrentMemoryEntry {
        memory_entry_id: "entry-3".to_owned(),
        number: 3,
        version: 2,
        entry_type: MemoryEntryType::Foreshadowing,
        title: "铜钥匙".to_owned(),
        description: "旧的一句话。".to_owned(),
        text: "旧的正文。".to_owned(),
        flagged: true,
        author_part: false,
    };
    UpdateMemoryEntry {
        last: Some(LastMemoryVersion {
            memory_entry_id: "entry-3".to_owned(),
            number: 3,
            version,
            state,
            entry_type,
            title: "铜钥匙".to_owned(),
            description: "旧的一句话。".to_owned(),
        }),
        entries: vec![entry],
        next_entry_number: 4,
        expected_version: 2,
        title: "铜钥匙".to_owned(),
        text: "新的正文。".to_owned(),
    }
}

/// A character entry is refused before each other check, and a deleted entry conflicts as deleted
/// with each expected version. The store tests have each other row.
#[test]
fn the_checks_of_the_outcome_table_come_in_order() {
    let (current, deleted) = (MemoryEntryState::Current, MemoryEntryState::Deleted);
    let other = MemoryEntryType::Foreshadowing;
    let outcomes = [
        update(3, deleted, MemoryEntryType::Character),
        update(3, deleted, other),
        update(3, current, other),
        UpdateMemoryEntry {
            last: None,
            ..update(2, current, other)
        },
    ]
    .map(|command| update_memory_entry(&command));

    assert_eq!(
        outcomes,
        [
            TransitionOutcome::Refused(UpdateMemoryEntryRefusal::CharacterEntry),
            TransitionOutcome::Conflicted(UpdateMemoryEntryConflict::EntryDeleted),
            TransitionOutcome::Conflicted(UpdateMemoryEntryConflict::EntryChanged),
            TransitionOutcome::Refused(UpdateMemoryEntryRefusal::EntryNotFound),
        ]
    );
}

/// The description of a new text is its start as one line: each run of white space is one space,
/// and the description stops at its limit with no space at its end. The new version has no flag.
#[test]
fn the_description_is_the_start_of_the_new_text_as_one_line() {
    let long = format!("{} 尾", "长".repeat(MEMORY_DESCRIPTION_MAX_CHARS - 1));
    let versions = ["钥匙在井底。\n\n  阿青\t知道。", long.as_str()].map(|text| {
        match update_memory_entry(&UpdateMemoryEntry {
            text: text.to_owned(),
            ..update(2, MemoryEntryState::Current, MemoryEntryType::Foreshadowing)
        }) {
            TransitionOutcome::Applied(version) => (version.description, version.flag.is_none()),
            other => panic!("the change must apply: {other:?}"),
        }
    });

    assert_eq!(
        versions,
        [
            ("钥匙在井底。 阿青 知道。".to_owned(), true),
            ("长".repeat(MEMORY_DESCRIPTION_MAX_CHARS - 1), true),
        ]
    );
}
