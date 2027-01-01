use std::collections::HashMap;

use serde_json::{Value, json};

use super::{PROPOSE_REPLACEMENT_TOOL_SPEC, ProposedReplacement, ReplacementRefusal, parameters};
use crate::{
    CONTEXT_ITEM_TOKEN_LIMIT, IntakeRefusal, PairMatch, PlaceSide, ReadableBlock, ReadableChapter,
    ReadableManuscript, ReplacementSuggestion, ToolIntake, block_text_digest,
};

/// Live Chapters with one Revision each. The Block `n` of the Chapter `c` has the identity `c-n`.
pub(crate) fn chapters(blocks: &[&[&str]]) -> Vec<ReadableChapter> {
    (1..)
        .zip(blocks)
        .map(|(chapter, blocks)| ReadableChapter {
            chapter_id: format!("chapter-{chapter}"),
            address: chapter,
            title: format!("第{chapter}章"),
            revision_id: format!("revision-{chapter}"),
            blocks: (1..)
                .zip(*blocks)
                .map(|(block, text)| ReadableBlock {
                    block_id: format!("{chapter}-{block}"),
                    text: (*text).to_owned(),
                })
                .collect(),
        })
        .collect()
}

pub(crate) fn proposed(pairs: Value) -> ProposedReplacement {
    let arguments = json!({"summary": "全书找到三种叫法。", "pairs": pairs});
    match PROPOSE_REPLACEMENT_TOOL_SPEC.intake(&arguments) {
        Ok(ToolIntake::ProposeReplacement(proposed)) => proposed,
        other => panic!("{other:?}"),
    }
}

/// The record of a call of a Run that got the present text.
pub(crate) fn admitted(
    pairs: Value,
    chapters: &[ReadableChapter],
) -> Result<ReplacementSuggestion, ReplacementRefusal> {
    proposed(pairs).admit(
        chapters,
        &ReadableManuscript::whole(chapters.to_vec()),
        &HashMap::new(),
    )
}

/// One place of the arguments: `1-2` is each match of the Block, `1-2:3` is its third match, and a text
/// after a space is the reason.
fn place(place: &str) -> Value {
    let (at, reason) = match place.split_once(' ') {
        Some((at, reason)) => (at, Some(reason)),
        None => (place, None),
    };
    let (block_id, number) = match at.split_once(':') {
        Some((block_id, number)) => (block_id, Some(number.parse::<u32>().unwrap())),
        None => (at, None),
    };
    let mut place = json!({"block_id": block_id, "match": number});
    if let Some(reason) = reason {
        place["reason"] = json!(reason);
    }
    place
}

pub(crate) fn judged(text: &str, replacement: &str, sides: [&[&str]; 3]) -> Value {
    let [change, keep, unsure] =
        sides.map(|places| places.iter().map(|at| place(at)).collect::<Vec<_>>());
    json!({
        "text": text,
        "replacement": replacement,
        "places": {"change": change, "keep": keep, "unsure": unsure},
    })
}

pub(crate) fn certain(text: &str, replacement: &str) -> Value {
    json!({"text": text, "replacement": replacement, "places": null})
}

fn counts(suggestion: &ReplacementSuggestion) -> Vec<u64> {
    suggestion.pairs.iter().map(|pair| pair.count).collect()
}

fn refusal(chapters: &[ReadableChapter], pairs: Value) -> (&'static str, String) {
    let refusal = admitted(pairs, chapters).unwrap_err();
    (refusal.label(), refusal.result("call-1").text)
}

/// Case 1: a name without doubt needs no list of places in the arguments, and its count is each
/// match of the manuscript.
/// The words that tell the model to end the Run with no second answer (ADR 0174).
#[test]
fn the_result_of_an_accepted_call_has_these_words() {
    assert_eq!(
        super::REPLACEMENT_WAITS_RESULT,
        "StoryOS shows your summary and the card to the author, and the replacement waits for the \
         decision of the author. The manuscript has no change yet. Your summary is the answer: call \
         finish with no text. Write a text beside finish only when the author also asked for \
         something else."
    );
}

#[test]
fn a_name_without_doubt_has_one_pair_and_no_place() {
    let block = "林舟看着林舟。";
    let blocks = [block; 4];
    let chapters = chapters(&[&blocks[..]; 40]);
    let admitted = admitted(json!([certain("林舟", "林晚")]), &chapters).unwrap();
    assert_eq!(
        (
            counts(&admitted),
            admitted.judged.len(),
            admitted.revision_ids.len()
        ),
        (vec![320], 0, 40)
    );
}

/// Case 2: the record has the result of each place of a name with doubt, for the exact text of its
/// Block, and the count of the pair is of the places that change.
#[test]
fn a_name_with_doubt_keeps_the_result_of_each_place() {
    let first = "小舟说，小舟靠岸了，小舟笑了。";
    let chapters = chapters(&[&[first, "林舟来了。"], &["小舟，小舟。"]]);
    let pairs = json!([
        certain("林舟", "林晚"),
        judged(
            "小舟",
            "小晚",
            [&["1-1:1", "2-1"], &["1-1:2 说的是船"], &["1-1:3 都说得通"]]
        ),
    ]);
    let admitted = admitted(pairs, &chapters).unwrap();
    let results: Vec<_> = (admitted.judged.iter())
        .map(|block| {
            let results: Vec<_> = (block.results.iter())
                .map(|result| (result.place, result.side, result.reason.as_deref()))
                .collect();
            (block.block_id.as_str(), block.text_digest.clone(), results)
        })
        .collect();
    let at = |start| PairMatch { pair: 1, start };
    assert_eq!(
        (counts(&admitted), results),
        (
            vec![1, 3],
            vec![
                (
                    "1-1",
                    block_text_digest(first),
                    vec![
                        (at(0), PlaceSide::Change, None),
                        (at(12), PlaceSide::Keep, Some("说的是船")),
                        (at(30), PlaceSide::Unsure, Some("都说得通")),
                    ]
                ),
                (
                    "2-1",
                    block_text_digest("小舟，小舟。"),
                    vec![
                        (at(0), PlaceSide::Change, None),
                        (at(9), PlaceSide::Change, None),
                    ]
                ),
            ]
        )
    );
}

/// A paragraph that the author changed after the Run got it: its results are for the earlier text, so
/// its place is not in the count.
#[test]
fn a_result_is_for_the_text_that_the_run_got() {
    let chapters = chapters(&[&["小舟走了。", "小舟。"]]);
    let read = HashMap::from([
        ("1-1".to_owned(), "小舟来了。".to_owned()),
        ("1-2".to_owned(), "小舟。".to_owned()),
    ]);
    let pairs = json!([judged("小舟", "小晚", [&["1-1", "1-2"], &[], &[]])]);
    let admitted = proposed(pairs)
        .admit(
            &chapters,
            &ReadableManuscript::whole(chapters.clone()),
            &read,
        )
        .unwrap();
    assert_eq!(
        (counts(&admitted), admitted.judged[0].text_digest.as_str()),
        (vec![1], block_text_digest("小舟来了。").as_str())
    );
}

/// The call gives a result only for the matches that it can read. Each other match of a name with doubt
/// waits for the author, also one that longer words across the caret take, and a name with no doubt changes in
/// each place. No refusal names a hidden place.
#[test]
fn a_match_that_the_call_cannot_read_waits_for_the_author() {
    let chapters = chapters(&[&["小舟来了。", "林舟和小舟山，小舟"], &["小舟。林舟。"]]);
    let caret = crate::InsertionPoint {
        chapter_id: "chapter-1".to_owned(),
        base_authoritative_revision_id: "revision-1".to_owned(),
        place: crate::InsertionPlace::Caret {
            point: crate::TextPoint {
                manuscript_block_id: "1-2".to_owned(),
                offset: 5,
            },
        },
    };
    let readable = ReadableManuscript::before(&caret, chapters.clone());
    let admit = |pairs| proposed(pairs).admit(&chapters, &readable, &HashMap::new());
    let pairs = |change: &[&str]| {
        json!([
            certain("林舟", "林晚"),
            judged("小舟", "小晚", [change, &[], &[]]),
            judged("小舟山", "小晚山", [&[], &[], &[]]),
        ])
    };
    assert_eq!(
        admit(pairs(&["1-1", "1-2"])).unwrap_err().label(),
        "no_match",
        "the longer words are not in the readable text"
    );
    let pairs = |change: &[&str]| {
        json!([
            certain("林舟", "林晚"),
            judged("小舟", "小晚", [change, &[], &[]])
        ])
    };
    let admitted = admit(pairs(&["1-1", "1-2"])).unwrap();
    let results: Vec<_> = (admitted.judged.iter())
        .flat_map(|block| {
            (block.results.iter()).map(|result| {
                let at = (block.block_id.as_str(), result.place.start);
                (at, result.side, result.after_caret)
            })
        })
        .collect();
    assert_eq!(
        (counts(&admitted), results),
        (
            vec![2, 2],
            vec![
                (("1-1", 0), PlaceSide::Change, false),
                (("1-2", 9), PlaceSide::Change, false),
                (("1-2", 21), PlaceSide::Unsure, true),
                (("2-1", 0), PlaceSide::Unsure, true),
            ]
        )
    );
    let refused = admit(pairs(&["1-1"])).unwrap_err().result("call-1").text;
    assert!(
        refused.contains("1 matches have no result") && !refused.contains("2-1"),
        "{refused}"
    );
}

/// Case 3: the Host refuses results that are not equal to the matches, and it names each place to
/// correct.
#[test]
fn results_that_are_not_equal_to_the_matches_are_refused_with_each_place() {
    let chapters = chapters(&[&["小舟，小舟。", "没有。"], &["小舟。", "小舟。"]]);
    let pairs = judged(
        "小舟",
        "小晚",
        [
            &["1-1:1", "1-1:1", "1-1:3", "1-2"],
            &["2-2 船"],
            &["9-9 船"],
        ],
    );
    assert_eq!(
        refusal(&chapters, json!([pairs])),
        (
            "places",
            "The Host refused this call because the results are not equal to the matches in the \
             text that you can read, so the author sees no replacement. 2 matches have no result, 3 \
             results name no match, and 1 matches have two results. Correct these places, and call \
             again with the result of each match:\n\
             [no result] \"小舟\" in Chapter 1, block 1, block_id 1-1, match 2\n\
             [no result] \"小舟\" in Chapter 2, block 1, block_id 2-1, match 1\n\
             [no such match] \"小舟\" in block_id 1-1, match 3\n\
             [no such match] \"小舟\" in block_id 1-2, each match\n\
             [no such match] \"小舟\" in block_id 9-9, each match\n\
             [two results] \"小舟\" in block_id 1-1, match 1"
                .to_owned()
        )
    );
}

/// Case 3 with many places: the result of the refusal stays in the limit of one Context item.
#[test]
fn the_places_to_correct_fit_in_one_context_item() {
    let blocks = vec!["小舟。"; 2_000];
    let chapters = chapters(&[&blocks]);
    let pairs = json!([judged("小舟", "小晚", [&[], &[], &[]])]);
    let (_, text) = refusal(&chapters, pairs);
    let tokens = crate::count_stored_text(&text).character_count;
    assert!(
        text.contains("2000 matches have no result")
            && text.ends_with(" more places]")
            && tokens <= CONTEXT_ITEM_TOKEN_LIMIT
    );
}

/// Case 5: names inside names. The number of a match counts each match of the words, also those inside
/// longer words of another pair, and a result for such a place has no effect.
#[test]
fn a_match_has_the_number_that_the_search_shows() {
    let chapters = chapters(&[&["林舟叫小舟，舟哥也叫舟。"]]);
    let pairs = |places: [&[&str]; 3]| {
        json!([
            certain("林舟", "林晚"),
            certain("小舟", "小晚"),
            certain("舟哥", "晚哥"),
            judged("舟", "晚", places),
        ])
    };
    let one = admitted(pairs([&["1-1:4"], &[], &[]]), &chapters);
    let all = admitted(
        pairs([&["1-1:4"], &["1-1:1 -", "1-1:2 -", "1-1:3 -"], &[]]),
        &chapters,
    );
    assert_eq!(one.as_ref().map(counts), Ok(vec![1, 1, 1, 1]));
    assert_eq!(one, all);
    let (label, text) = refusal(&chapters, pairs([&["1-1:1"], &[], &[]]));
    assert!(
        label == "places"
            && text.contains("[no result] \"舟\" in Chapter 1, block 1, block_id 1-1, match 4")
    );
}

/// Case 22, and the other words that the command cannot take. Empty new words are permitted.
#[test]
fn words_that_the_command_cannot_take_are_refused() {
    let chapters = chapters(&[&["林舟和小舟。"]]);
    let label = |pairs| match admitted(pairs, &chapters) {
        Ok(_) => "accepted",
        Err(refusal) => refusal.label(),
    };
    let long = "舟".repeat(1025);
    assert_eq!(
        [
            label(json!([certain("林舟", "林舟")])),
            label(json!([certain("林舟", "")])),
            label(json!([certain("林舟", "林\n晚")])),
            label(json!([certain("", "林晚")])),
            label(json!([certain("林舟", &long)])),
            label(json!([certain("林舟", "林晚"), certain("林舟", "陈砚")])),
            label(json!([certain("孤舟", "孤晚")])),
            label(json!([certain("林舟", "林晚"), certain("林", "陈")])),
            label(json!([])),
        ],
        [
            "same_words",
            "accepted",
            "words",
            "words",
            "words",
            "repeated_words",
            "no_match",
            "no_match",
            "no_pair",
        ]
    );
    assert_eq!(
        ReplacementRefusal::NoMatch("孤舟".to_owned())
            .result("call-1")
            .text,
        "The Host refused this call because the manuscript text that you can read has no match of the \
         words \"孤舟\" that is not a part of longer words of another pair, so the author sees no \
         replacement."
    );
}

/// The intake takes only the declared fields, and no text that the store cannot keep. The stored
/// arguments give the same call again.
#[test]
fn the_intake_takes_the_declared_fields() {
    let intake = |arguments: &Value| PROPOSE_REPLACEMENT_TOOL_SPEC.intake(arguments);
    let valid = json!({
        "summary": "一句话。",
        "pairs": [certain("林舟", "林晚"), judged("小舟", "小晚", [&["1-1"], &["1-2:2 船"], &[]])],
    });
    assert_eq!(intake(&valid).unwrap().arguments(), valid);
    let mut nul = valid.clone();
    nul["pairs"][1]["places"]["keep"][0]["reason"] = json!("船\u{0}");
    let mut extra = valid.clone();
    extra["pairs"][0]["note"] = json!("-");
    assert_eq!(
        [
            intake(&nul),
            intake(&extra),
            intake(&json!({"summary": "-"}))
        ],
        [
            Err(IntakeRefusal::UnstorableText),
            Err(IntakeRefusal::Malformed),
            Err(IntakeRefusal::Malformed),
        ]
    );
}

/// A strict schema requires each property of each object and permits no other one.
#[test]
fn the_schema_is_strict_at_each_level() {
    fn check(schema: &Value) {
        if let Some(properties) = schema["properties"].as_object() {
            let mut required: Vec<&str> = (schema["required"].as_array().unwrap().iter())
                .map(|name| name.as_str().unwrap())
                .collect();
            required.sort_unstable();
            assert_eq!(properties.keys().collect::<Vec<_>>(), required);
            assert_eq!(schema["additionalProperties"], json!(false));
            properties.values().for_each(check);
        }
        if !schema["items"].is_null() {
            check(&schema["items"]);
        }
    }
    check(&parameters());
}
