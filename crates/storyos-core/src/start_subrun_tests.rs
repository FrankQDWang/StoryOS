use serde_json::json;

use super::{
    START_SUBRUN_TOOL_SPEC, SubrunEnd, SubrunRefusal, refused_subrun_call, subrun_refusal,
    subrun_result, subrun_scope,
};
use crate::{AgentRunStatus, IntakeRefusal, SubrunScopes, ToolCallState, ToolIntake, WritingScope};

/// ADR 0103: a call is accepted when the title has 1 through 40
/// characters on one line, the brief has 1 through 4000 characters, neither is only white space,
/// and the Run has fewer than 4 Subrun Requests. A refused call gets the sentence of the first
/// rule that failed, as a `refused` call with the label of that rule. Each digest is the SHA-256
/// of the sentence, which `sha256sum` gives.
#[test]
fn a_subrun_call_is_accepted_only_in_the_bounds_and_a_refusal_gives_the_first_rule() {
    let title = "雪".repeat(40);
    let brief = "雪".repeat(4000);
    let cases = [
        (title.as_str(), brief.as_str(), 3, None),
        ("读", "读", 0, None),
        ("", "读", 0, Some(SubrunRefusal::Title)),
        ("  ", "读", 0, Some(SubrunRefusal::Title)),
        (&*"雪".repeat(41), "读", 0, Some(SubrunRefusal::Title)),
        ("读\n第一章", "读", 0, Some(SubrunRefusal::Title)),
        ("读\u{2028}", "读", 0, Some(SubrunRefusal::Title)),
        ("", "", 4, Some(SubrunRefusal::Title)),
        ("读", "", 0, Some(SubrunRefusal::Brief)),
        ("读", " \n ", 0, Some(SubrunRefusal::Brief)),
        ("读", &*"雪".repeat(4001), 4, Some(SubrunRefusal::Brief)),
        ("读", "第一行\n第二行", 4, Some(SubrunRefusal::RequestCount)),
    ];
    let results: Vec<_> = (cases.iter())
        .map(|(title, brief, requests, _)| subrun_refusal(title, brief, *requests))
        .collect();
    let expected: Vec<_> = cases.iter().map(|case| case.3).collect();
    let sentences: Vec<_> = [
        SubrunRefusal::Title,
        SubrunRefusal::Brief,
        SubrunRefusal::RequestCount,
    ]
    .map(|refusal| {
        let (state, label, result) = refused_subrun_call(refusal);
        (state, label, result.text, result.digest, result.bytes)
    })
    .into();

    assert_eq!(
        (results, sentences),
        (
            expected,
            vec![
                (
                    ToolCallState::Refused,
                    Some("subrun_title"),
                    "The title must have 1 through 40 characters on one line.".to_owned(),
                    "sha256:d480764421bbf3f913671b6dd6210cefca804928927b69f263510e315843ad10"
                        .to_owned(),
                    56
                ),
                (
                    ToolCallState::Refused,
                    Some("subrun_brief"),
                    "The brief must have 1 through 4000 characters.".to_owned(),
                    "sha256:9236cd06bce3db138b9e52cfab25613a4d79cf413019f9b467ad6bea895f737a"
                        .to_owned(),
                    46
                ),
                (
                    ToolCallState::Refused,
                    Some("subrun_request_count"),
                    "One author request can start at most 4 Subruns.".to_owned(),
                    "sha256:5d9f54fde15b57e0c149e96b0014102c6f6f61e8b1e831b793e36e3e407bd2b9"
                        .to_owned(),
                    47
                ),
            ]
        )
    );
}

/// The intake takes the two strings and the whole-book Boolean, which a stored call from before it does not
/// have, and it refuses another field, a missing field, and a text
/// that the ToolCall record cannot hold.
#[test]
fn the_intake_takes_the_title_the_brief_and_the_whole_book() {
    let intake = |arguments| START_SUBRUN_TOOL_SPEC.intake(&arguments);
    assert_eq!(
        (
            intake(json!({"title": "读", "brief": "读第一章"})),
            intake(json!({"title": "读", "brief": "读", "whole_book": true}))
                .map(|call| call.arguments()),
            intake(json!({"title": "读"})),
            intake(json!({"title": "读", "brief": "读", "chapter": 1})),
            intake(json!({"title": "读\u{0}", "brief": "读"})),
        ),
        (
            Ok(ToolIntake::StartSubrun {
                title: "读".to_owned(),
                brief: "读第一章".to_owned(),
                whole_book: false,
            }),
            Ok(json!({"title": "读", "brief": "读", "whole_book": true})),
            Err(IntakeRefusal::Malformed),
            Err(IntakeRefusal::Malformed),
            Err(IntakeRefusal::UnstorableText),
        )
    );
}

/// Only a RunStep that cannot read later text needs the wider scope of a review.
#[test]
fn a_whole_book_subrun_is_a_review_only_when_its_parent_cannot_read_later_text() {
    let insertion_point = crate::InsertionPoint {
        chapter_id: "chapter-1".to_owned(),
        base_authoritative_revision_id: "revision-1".to_owned(),
        place: crate::InsertionPlace::ChapterEnd,
    };
    let prefix = Some(WritingScope::PermittedPrefix {
        insertion_point: insertion_point.clone(),
    });
    let no_later = Some(WritingScope::NoLaterText { insertion_point });
    let review = Some(WritingScope::WholeBookReview);
    for (parent, whole_book, expected) in [
        (&prefix, true, &review),
        (&None, true, &review),
        (&no_later, true, &no_later),
        (&prefix, false, &prefix),
        (&None, false, &None),
        (&no_later, false, &no_later),
    ] {
        assert_eq!(&subrun_scope(parent.clone(), whole_book), expected);
    }
}

/// Item 8 of #436: a queued or claimed Subrun gives no result, so the call continues it. A
/// completed Subrun gives its final answer text. A Subrun refused because its request was too
/// long gives the sentence of that cause. Each other end with no final answer, and an answer that the ToolCall
/// record cannot hold, give the sentence of no result.
#[test]
fn the_result_is_the_final_answer_or_the_sentence_of_the_end() {
    let (review, bounded) = (
        WritingScope::WholeBookReview,
        WritingScope::PermittedPrefix {
            insertion_point: crate::InsertionPoint {
                chapter_id: "chapter-1".to_owned(),
                base_authoritative_revision_id: "revision-1".to_owned(),
                place: crate::InsertionPlace::ChapterEnd,
            },
        },
    );
    let end_in = |status, final_answer, too_long, parent| {
        let end = SubrunEnd {
            status,
            final_answer,
            too_long,
        };
        subrun_result(
            end,
            SubrunScopes {
                parent: Some(parent),
                subrun: Some(&review),
            },
        )
        .map(|result| result.text)
    };
    let end = |status, final_answer, too_long| end_in(status, final_answer, too_long, &review);
    let withheld = |status, final_answer| end_in(status, final_answer, false, &bounded);
    let no_result = Some("The Subrun ended with no result.".to_owned());
    let long = "雪".repeat(crate::TOOL_RESULT_TEXT_MAX_BYTES / 3 + 1);
    assert_eq!(
        [
            end(AgentRunStatus::Queued, None, false),
            end(AgentRunStatus::Claimed, None, false),
            end(AgentRunStatus::Completed, Some("第一章有灯。"), false),
            end(AgentRunStatus::Completed, Some(&long), false),
            end(AgentRunStatus::Completed, Some(""), false),
            end(AgentRunStatus::Completed, None, false),
            end(AgentRunStatus::Refused, None, true),
            end(AgentRunStatus::Refused, None, false),
            end(AgentRunStatus::Waiting, None, true),
            end(AgentRunStatus::Paused, None, false),
            withheld(AgentRunStatus::Completed, Some("凶手是管家。")),
            withheld(AgentRunStatus::Completed, None),
        ],
        [
            None,
            None,
            Some("第一章有灯。".to_owned()),
            no_result.clone(),
            no_result.clone(),
            no_result.clone(),
            Some(
                "The Subrun ended with no result, because its reading was too long for one \
                 Subrun. Give a smaller task."
                    .to_owned()
            ),
            no_result.clone(),
            no_result.clone(),
            no_result.clone(),
            Some(
                "The Subrun has an answer, but it can tell text after the place where the author \
                 works, so it is not here. The author can read it in the subtask. Tell \
                 the author that the answer is in the subtask, and do not start the same task again."
                    .to_owned()
            ),
            no_result,
        ]
    );
}
