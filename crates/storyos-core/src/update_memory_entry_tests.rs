use super::{
    MemoryEntryEdit, UpdateMemoryEntry, UpdateMemoryEntryConflict, UpdateMemoryEntryNoEffect,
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
        author_text: None,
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
/// An applied change shows its title, description, and text.
fn change(
    title: &str,
    text: &str,
    count: u64,
) -> TransitionOutcome<
    (String, String, String),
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
        TransitionOutcome::Applied(MemoryEntryEdit { version, .. }) => {
            TransitionOutcome::Applied((version.title, version.description, version.text))
        }
        TransitionOutcome::NoEffect(reason) => TransitionOutcome::NoEffect(reason),
        TransitionOutcome::Conflicted(reason) => TransitionOutcome::Conflicted(reason),
        TransitionOutcome::Refused(refusal) => TransitionOutcome::Refused(refusal),
    }
}

/// A deleted entry conflicts as deleted with each expected version. The store tests have each other
/// row.
#[test]
fn the_checks_of_the_outcome_table_come_in_order() {
    let (current, deleted) = (MemoryEntryState::Current, MemoryEntryState::Deleted);
    let other = MemoryEntryType::Foreshadowing;
    let outcomes = [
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
            TransitionOutcome::Conflicted(UpdateMemoryEntryConflict::EntryDeleted),
            TransitionOutcome::Conflicted(UpdateMemoryEntryConflict::EntryChanged),
            TransitionOutcome::Refused(UpdateMemoryEntryRefusal::EntryNotFound),
        ]
    );
}

/// The rules of the title and the text come first. Then a change that keeps the trimmed title and
/// the exact text is `unchanged`, also with 301 entries, which is above the limit of the Memory
/// Index; a change of a value then is refused as `memory_index_full`. A change of the title alone
/// keeps the description.
#[test]
fn unchanged_comes_after_the_rules_of_the_values_and_before_the_room_of_the_index() {
    let applied = |title: &str, description: &str, text: &str| {
        TransitionOutcome::Applied((title.to_owned(), description.to_owned(), text.to_owned()))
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
            TransitionOutcome::Applied((_, description, _)) => description,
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

/// The entries of the character tests: the two parts of 林舟, the part of the background work of
/// 老周, and the part of the author of 苏晚.
fn character_entries() -> Vec<CurrentMemoryEntry> {
    [
        (1, "林舟", true),
        (2, "林舟", false),
        (3, "老周", false),
        (4, "苏晚", true),
    ]
    .map(|(number, title, author_part)| CurrentMemoryEntry {
        entry_type: MemoryEntryType::Character,
        title: title.to_owned(),
        author_part,
        ..entry(number)
    })
    .to_vec()
}

/// The outcome of an edit of the character entry `number`: the title, the text, whether the text
/// changed, and the number, the version, and the name of the other part when it gets the new name.
fn edit_character(
    number: u64,
    title: &str,
    text: &str,
) -> Result<(String, String, bool, Option<String>), String> {
    let entries = character_entries();
    let named = entries.iter().find(|entry| entry.number == number).unwrap();
    let command = UpdateMemoryEntry {
        last: Some(LastMemoryVersion {
            memory_entry_id: named.memory_entry_id.clone(),
            number,
            version: 2,
            state: MemoryEntryState::Current,
            entry_type: MemoryEntryType::Character,
            title: named.title.clone(),
            description: named.description.clone(),
        }),
        entries: entries.clone(),
        next_entry_number: 5,
        expected_version: 2,
        title: title.to_owned(),
        text: text.to_owned(),
    };
    match update_memory_entry(&command) {
        TransitionOutcome::Applied(edit) => Ok((
            edit.version.title,
            edit.version.text,
            edit.text_changed,
            (edit.renamed).map(|part| format!("{} {} {}", part.number, part.version, part.title)),
        )),
        TransitionOutcome::NoEffect(_) => Err("unchanged".to_owned()),
        TransitionOutcome::Conflicted(_) => Err("conflicted".to_owned()),
        TransitionOutcome::Refused(refusal) => Err(refusal.label().to_owned()),
    }
}

/// ADR 0171: the author edits each part of a character file. An edit of a text changes no other
/// part. A new name goes to the other part of the file, and it is not the name of another
/// character in the part of the author or of the background work.
#[test]
fn an_edit_of_a_character_changes_its_part_and_a_new_name_goes_to_each_part() {
    let long = "字".repeat(4001);
    let applied = |title: &str, text: &str, text_changed: bool, renamed: Option<&str>| {
        Ok((
            title.to_owned(),
            text.to_owned(),
            text_changed,
            renamed.map(str::to_owned),
        ))
    };
    let refused = |label: &str| Err(label.to_owned());

    assert_eq!(
        [
            edit_character(1, "林舟", "新的正文。"),
            edit_character(2, "林舟", "新的正文。"),
            edit_character(3, "老周", &long[..3 * 4000]),
            edit_character(1, " 林渡 ", "旧的正文。"),
            edit_character(1, "林渡", "新的正文。"),
            edit_character(3, "周伯", "旧的正文。"),
            edit_character(1, "老周", "旧的正文。"),
            edit_character(3, "苏晚", "新的正文。"),
            edit_character(1, "林舟", "旧的正文。"),
            edit_character(1, " ", "旧的正文。"),
            edit_character(1, "林舟", " "),
            edit_character(1, "林舟", &long),
        ],
        [
            applied("林舟", "新的正文。", true, None),
            applied("林舟", "新的正文。", true, None),
            applied("老周", &long[..3 * 4000], true, None),
            applied("林渡", "旧的正文。", false, Some("2 3 林渡")),
            applied("林渡", "新的正文。", true, Some("2 3 林渡")),
            applied("周伯", "旧的正文。", false, None),
            refused("memory_entry_exists"),
            refused("memory_entry_exists"),
            refused("unchanged"),
            refused("memory_entry_invalid"),
            refused("memory_entry_invalid"),
            refused("memory_entry_too_long"),
        ]
    );
}

/// ADR 0171: the room of the Memory Index counts the new name in the line of each part of the
/// character file. The Index has room for the longer name in one line and not in two.
#[test]
fn a_new_name_needs_room_in_the_line_of_each_part() {
    let renamed = |other: &str| {
        let mut entries = character_entries();
        entries[1].title = other.to_owned();
        entries.extend((5..=197).map(|number| CurrentMemoryEntry {
            description: "字".repeat(if number == 5 { 90 } else { 100 }),
            ..entry(number)
        }));
        let command = UpdateMemoryEntry {
            last: Some(LastMemoryVersion {
                memory_entry_id: "entry-1".to_owned(),
                number: 1,
                version: 2,
                state: MemoryEntryState::Current,
                entry_type: MemoryEntryType::Character,
                title: "林舟".to_owned(),
                description: "旧的一句话。".to_owned(),
            }),
            entries,
            next_entry_number: 198,
            expected_version: 2,
            title: "林".repeat(30),
            text: "旧的正文。".to_owned(),
        };
        matches!(update_memory_entry(&command), TransitionOutcome::Applied(_))
    };
    // Entry 2 is the other part of the character, or it is another character.
    assert_eq!([renamed("林川"), renamed("林舟")], [true, false]);
}
