use super::{PairMatch, ReplacementPair, pair_matches, with_places_replaced};

fn pairs(pairs: &[(&str, &str)]) -> Vec<ReplacementPair> {
    (pairs.iter())
        .map(|(text, replacement)| ReplacementPair {
            text: (*text).to_owned(),
            replacement: (*replacement).to_owned(),
        })
        .collect()
}

fn all_replaced(block: &str, of: &[(&str, &str)]) -> (String, u64) {
    let pairs = pairs(of);
    let found = pair_matches(block, &pairs);
    (
        with_places_replaced(block, &pairs, &found),
        found.len() as u64,
    )
}

/// Case 5: with names inside names, the longest old text wins at each position, in each order of the
/// pairs, and a match is not in another match.
#[test]
fn the_longest_old_text_wins_at_each_position() {
    let block = "林舟，小舟，舟哥和一叶舟。";
    let expected = ("林晚，小晚，晚哥和一叶晚。".to_owned(), 4);
    let names = [
        ("舟", "晚"),
        ("林舟", "林晚"),
        ("小舟", "小晚"),
        ("舟哥", "晚哥"),
    ];
    let mut reversed = names;
    reversed.reverse();

    assert_eq!(
        [all_replaced(block, &names), all_replaced(block, &reversed)],
        [expected.clone(), expected]
    );
    assert_eq!(
        pair_matches("舟哥，小舟。", &pairs(&names)),
        [
            PairMatch { pair: 3, start: 0 },
            PairMatch { pair: 2, start: 9 }
        ]
    );
}

/// An earlier match wins against a longer one that starts inside it.
#[test]
fn a_match_ends_before_the_next_one_starts() {
    assert_eq!(
        all_replaced(
            "小舟哥来了。",
            &[("小舟", "小晚"), ("舟哥哥", "晚哥哥"), ("舟哥", "晚哥")]
        ),
        ("小晚哥来了。".to_owned(), 1)
    );
}

/// Case 6: two names change with each other, because the pass does not search a new text again.
#[test]
fn two_names_change_with_each_other() {
    assert_eq!(
        all_replaced(
            "林舟看着陈默，陈默不看林舟。",
            &[("林舟", "陈默"), ("陈默", "林舟")]
        ),
        ("陈默看着林舟，林舟不看陈默。".to_owned(), 4)
    );
}

/// With one pair, the matches are those of the search of the author.
#[test]
fn one_pair_has_the_matches_of_the_search() {
    for (block, text) in [
        ("AAAAA", "AA"),
        ("林舟林舟远", "林舟"),
        ("Lin met lin.", "Lin"),
        ("雾", ""),
        ("", "雾"),
    ] {
        let starts: Vec<usize> = (pair_matches(block, &pairs(&[(text, "-")])).iter())
            .map(|found| found.start)
            .collect();
        assert_eq!(
            starts,
            crate::exact_matches(block, text).collect::<Vec<_>>(),
            "{text} in {block}"
        );
    }
    assert_eq!(
        all_replaced("林舟，林舟。", &[("林舟", "林舟远")]),
        ("林舟远，林舟远。".to_owned(), 2)
    );
    assert_eq!(
        all_replaced("林舟，林舟。", &[("林舟", "")]),
        ("，。".to_owned(), 2)
    );
}

/// A match that stays keeps its text, and no shorter pair changes a part of it.
#[test]
fn a_match_that_stays_keeps_all_of_its_text() {
    let names = pairs(&[("小舟", "小晚"), ("舟", "晚")]);
    let found = pair_matches("小舟里，小舟叫舟。", &names);
    assert_eq!(
        with_places_replaced("小舟里，小舟叫舟。", &names, &found[1..]),
        "小舟里，小晚叫晚。"
    );
}

/// The manuscript with the known answers: each match of a name with doubt has one answer, and no
/// other word has one, so a test and the live run can count each wrong change.
#[test]
fn the_test_manuscript_has_one_answer_for_each_place_with_doubt() {
    let manuscript: serde_json::Value =
        serde_json::from_str(include_str!("replacement_manuscript.json")).unwrap();
    let with_doubt: Vec<&str> = (manuscript["requests"].as_array().unwrap().iter())
        .flat_map(|request| request["pairs"].as_array().unwrap())
        .filter(|pair| pair["doubt"] == true)
        .map(|pair| pair["text"].as_str().unwrap())
        .collect();
    let names = pairs(
        &with_doubt
            .iter()
            .map(|text| (*text, ""))
            .collect::<Vec<_>>(),
    );
    let answers = ["〔换〕", "〔不换〕", "〔拿不准〕"];
    let mut counts = vec![[0; 3]; names.len()];
    let lines = (manuscript["chapters"].as_array().unwrap().iter())
        .flat_map(|chapter| chapter["paragraphs"].as_array().unwrap())
        .map(|line| line.as_str().unwrap());
    for line in lines {
        let found = pair_matches(line, &names);
        for found in &found {
            let after = &line[found.start + names[found.pair].text.len()..];
            let answer = answers.iter().position(|answer| after.starts_with(answer));
            let answer = answer.unwrap_or_else(|| panic!("no answer: {after}"));
            counts[found.pair][answer] += 1;
        }
        let marks: usize = answers
            .iter()
            .map(|answer| line.matches(answer).count())
            .sum();
        assert_eq!(marks, found.len(), "{line}");
    }
    assert_eq!(
        (with_doubt, counts),
        (
            vec!["小舟", "船长", "旧灯"],
            vec![[9, 6, 3], [7, 7, 1], [4, 2, 0]]
        )
    );
}
