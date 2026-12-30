use super::*;
use LocationRefusal::*;

const REFUSALS: [LocationRefusal; 7] = [
    ConflictingReservation,
    ChangedHead,
    UnavailableTarget,
    StaleCandidate,
    GroupPreconditionFailed,
    Other,
    SameText,
];

#[test]
fn a_call_with_no_refused_change_gets_the_result_of_today() {
    assert_eq!(
        opened_proposal_result(&[(1, None), (2, None)]),
        PROPOSAL_WAITS_RESULT
    );
}

#[test]
fn each_stored_reason_has_its_refusal() {
    let reasons = [
        "conflicting_reservation",
        "changed_head",
        "unavailable_target",
        "stale_candidate",
        "group_precondition_failed",
        "wrong_scope",
    ];

    // The opening does not store `SameText`: the validation leaves that change out.
    assert_eq!(reasons.map(LocationRefusal::of_reason), REFUSALS[..6]);
}

#[test]
fn the_result_names_each_refused_change_by_its_place_grouped_by_reason() {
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
        "StoryOS opened the Proposal of changes 1, 4, and 6 of this call, and it waits for the \
         decision of the author. StoryOS did not open the other changes, and the author has no \
         suggestion for them: changes 3 and 5 because the paragraph has an open change; change 2 \
         because the Chapter of the paragraph changed."
    );
}

#[test]
fn a_result_longer_than_the_limit_gives_the_count_of_each_group() {
    let places: Vec<_> = (1..=120)
        .map(|place| (place, (place > 20).then_some(UnavailableTarget)))
        .collect();

    assert_eq!(
        opened_proposal_result(&places),
        "StoryOS opened the Proposal of 20 changes of this call, and it waits for the decision of \
         the author. StoryOS did not open the other changes, and the author has no suggestion for \
         them: 100 because the paragraph is not in its Chapter."
    );
}

/// Each mix of the refusals, with few and with many changes, fits in the result limit of the
/// ToolSpec of `propose_edit` (512 bytes).
#[test]
fn the_result_of_each_mix_of_refusals_fits_in_the_limit_of_the_tool_spec() {
    let mut longest = 0;
    for mix in 1..1_u32 << REFUSALS.len() {
        let mixed: Vec<LocationRefusal> = (REFUSALS.iter().enumerate())
            .filter(|(bit, _)| mix & (1 << bit) != 0)
            .map(|(_, &refusal)| refusal)
            .collect();
        // The mix of all reasons has the longest count form, also with 6 digits in each count.
        let most = if mixed.len() == REFUSALS.len() {
            600_001
        } else {
            2001
        };
        for count in [mixed.len() + 1, most] {
            let places: Vec<_> = (1..=count)
                .map(|place| (place, (place > 1).then(|| mixed[place % mixed.len()])))
                .collect();
            longest = longest.max(opened_proposal_result(&places).len());
        }
    }

    assert!(
        longest <= PROPOSE_EDIT_TOOL_SPEC.result_text_max_bytes,
        "{longest}"
    );
}
