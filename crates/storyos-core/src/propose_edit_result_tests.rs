use super::*;
use crate::TOOL_RESULT_TEXT_MAX_BYTES;

#[test]
fn a_call_with_no_refused_change_gets_the_result_of_today() {
    assert_eq!(
        opened_proposal_result(&[(1, None), (2, None)]),
        PROPOSAL_WAITS_RESULT
    );
}

#[test]
fn the_result_names_each_refused_change_by_its_place_grouped_by_reason() {
    use LocationRefusal::*;
    let places = [
        (1, None),
        (2, Some(ChangedHead)),
        (3, Some(ConflictingReservation)),
        (4, None),
        (5, Some(ConflictingReservation)),
        (6, None),
    ];

    assert_eq!(
        opened_proposal_result(&places),
        "StoryOS opened the Proposal of changes 1, 4, and 6 of this call, and the Proposal waits \
         for the decision of the author. StoryOS did not open changes 3 and 5, because the \
         paragraph has an open change that waits for the decision of the author. StoryOS did not \
         open change 2, because the Chapter changed after this request read it. Do not say that \
         these changes were made. In your answer, tell the author in plain words which changes \
         StoryOS did not make and why. This Run cannot open another Proposal, so do not call \
         propose_edit again."
    );
}

#[test]
fn the_result_of_many_refused_changes_stays_under_the_result_limit() {
    let places: Vec<_> = (1..=2001)
        .map(|place| {
            (
                place,
                (place > 1).then_some(LocationRefusal::UnavailableTarget),
            )
        })
        .collect();

    assert!(opened_proposal_result(&places).len() < TOOL_RESULT_TEXT_MAX_BYTES / 16);
}
