use super::*;

#[test]
fn unicode_16_profile_matches_pinned_golden_cases() {
    let golden: serde_json::Value =
        serde_json::from_str(include_str!("statistics_unicode_16_0_0_v2.golden.json"))
            .expect("the statistics golden file must be JSON");
    assert_eq!(
        golden["profile"],
        serde_json::Value::String(STATISTICS_COUNTING_PROFILE.to_owned())
    );
    for case in golden["cases"]
        .as_array()
        .expect("golden cases must be an array")
    {
        let name = case["name"].as_str().expect("case name");
        let text = case["text"].as_str().expect("case text");
        assert_eq!(
            count_stored_text(text),
            TextStatistics {
                word_count: case["word_count"].as_u64().expect("word_count"),
                character_count: case["character_count"].as_u64().expect("character_count"),
            },
            "{name}"
        );
    }
}

#[test]
fn a_border_between_two_blocks_ends_a_word_and_is_no_character() {
    assert_eq!(
        count_stored_texts(["", "Hello", "", "world", ""]),
        TextStatistics {
            word_count: 2,
            character_count: 10,
        }
    );
    assert_eq!(
        count_stored_texts(["Hel", "lo"]),
        TextStatistics {
            word_count: 2,
            character_count: 5,
        }
    );
    assert_eq!(
        count_stored_texts(std::iter::empty::<&str>()),
        TextStatistics {
            word_count: 0,
            character_count: 0,
        }
    );
    assert_eq!(
        count_stored_texts(["", ""]),
        TextStatistics {
            word_count: 0,
            character_count: 0,
        }
    );
}
