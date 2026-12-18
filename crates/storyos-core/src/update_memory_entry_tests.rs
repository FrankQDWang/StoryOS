use super::{
    UpdateMemoryEntry, UpdateMemoryEntryConflict, UpdateMemoryEntryNoEffect,
    UpdateMemoryEntryRefusal, update_memory_entry,
};
use crate::{
    CurrentMemoryEntry, LastMemoryVersion, MEMORY_DESCRIPTION_MAX_CHARS, MemoryEntryState,
    MemoryEntryType, MemoryWriteRefusal, TransitionOutcome,
};

/// The entry 3, of the version 2, with the title 铜钥匙 and the text 旧的正文。
fn entry(number: u64) -> CurrentMemoryEntry {
    CurrentMemoryEntry {
        memory_entry_id: format!("entry-{number}"),
        number,
        version: 2,
        entry_type: MemoryEntryType::Foreshadowing,
        title: if number == 3 {
            "铜钥匙".to_owned()
        } else {
            format!("线索{number}")
        },
        description: "旧的一句话。".to_owned(),
        text: "旧的正文。".to_owned(),
        flagged: true,
        author_part: false,
    }
}

/// A change of the entry 3, of the type `entry_type`, whose last version is `version` in `state`.
fn update(version: u64, state: MemoryEntryState, entry_type: MemoryEntryType) -> UpdateMemoryEntry {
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
        entries: vec![entry(3)],
        next_entry_number: 4,
        expected_version: 2,
        title: "铜钥匙".to_owned(),
        text: "新的正文。".to_owned(),
    }
}

/// The outcome of a change of the entry 3 to `title` and `text`, with the entries 1 to `count`.
/// An applied change shows its title, description, text, and flag.
fn change(
    title: &str,
    text: &str,
    count: u64,
) -> TransitionOutcome<
    (String, String, String, bool),
    UpdateMemoryEntryNoEffect,
    UpdateMemoryEntryConflict,
    UpdateMemoryEntryRefusal,
> {
    let command = UpdateMemoryEntry {
        entries: (1..=count).map(entry).collect(),
        next_entry_number: count + 1,
        title: title.to_owned(),
        text: text.to_owned(),
        ..update(2, MemoryEntryState::Current, MemoryEntryType::Foreshadowing)
    };
    match update_memory_entry(&command) {
        TransitionOutcome::Applied(version) => TransitionOutcome::Applied((
            version.title,
            version.description,
            version.text,
            version.flag.is_some(),
        )),
        TransitionOutcome::NoEffect(reason) => TransitionOutcome::NoEffect(reason),
        TransitionOutcome::Conflicted(reason) => TransitionOutcome::Conflicted(reason),
        TransitionOutcome::Refused(refusal) => TransitionOutcome::Refused(refusal),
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

/// The rules of the title and the text come first. Then a change that keeps the trimmed title and
/// the exact text is `unchanged`, also with 301 entries, which is above the limit of the Memory
/// Index; a change of a value then is refused as `memory_index_full`. A change of the title alone
/// keeps the description, and the new version of a flagged entry has no flag.
#[test]
fn unchanged_comes_after_the_rules_of_the_values_and_before_the_room_of_the_index() {
    let applied = |title: &str, description: &str, text: &str| {
        TransitionOutcome::Applied((
            title.to_owned(),
            description.to_owned(),
            text.to_owned(),
            false,
        ))
    };
    let write = |refusal| TransitionOutcome::Refused(UpdateMemoryEntryRefusal::Write(refusal));
    let unchanged = TransitionOutcome::NoEffect(UpdateMemoryEntryNoEffect::Unchanged);

    assert_eq!(
        [
            change(" 铜钥匙 ", "旧的正文。", 3),
            change("铜钥匙\n", "旧的正文。", 3),
            change("铜钥匙", " ", 3),
            change("铜钥匙", "旧的正文。 ", 3),
            change("铜钥匙的来历", "旧的正文。", 3),
            change("铜钥匙", "旧的正文。", 301),
            change("铜钥匙", "新的正文。", 301),
        ],
        [
            unchanged.clone(),
            write(MemoryWriteRefusal::Invalid),
            write(MemoryWriteRefusal::Invalid),
            applied("铜钥匙", "旧的正文。", "旧的正文。 "),
            applied("铜钥匙的来历", "旧的一句话。", "旧的正文。"),
            unchanged,
            write(MemoryWriteRefusal::IndexFull),
        ]
    );
}

/// The description of a new text is its start as one line: each run of white space is one space,
/// and the description stops at its limit of characters.
#[test]
fn the_description_is_the_start_of_the_new_text_as_one_line() {
    let long = "长".repeat(MEMORY_DESCRIPTION_MAX_CHARS + 1);
    let descriptions = ["钥匙在井底。\n\n  阿青\t知道。", long.as_str()].map(|text| {
        match change("铜钥匙", text, 3) {
            TransitionOutcome::Applied((_, description, _, _)) => description,
            other => panic!("the change must apply: {other:?}"),
        }
    });

    assert_eq!(
        descriptions,
        [
            "钥匙在井底。 阿青 知道。".to_owned(),
            "长".repeat(MEMORY_DESCRIPTION_MAX_CHARS),
        ]
    );
}
