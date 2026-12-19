use super::{UndoAcceptanceLink, UndoAcceptanceLinkFacts, undo_acceptance_link};

#[test]
fn an_undo_acceptance_places_no_proposal_for_a_replaced_answer_or_a_reserved_block() {
    use UndoAcceptanceLink::{Derived, Reopen};
    let rows = [
        // (source Run replaced, head current, reservation blocked) → link
        ((false, true, false), Some(Reopen)),
        ((false, false, false), Some(Derived)),
        ((false, true, true), None),
        ((false, false, true), None),
        ((true, true, false), None),
        ((true, false, false), None),
        ((true, true, true), None),
        ((true, false, true), None),
    ];
    for ((source_run_replaced, head_current, reservation_blocked), link) in rows {
        let facts = UndoAcceptanceLinkFacts {
            source_run_replaced,
            head_current,
            reservation_blocked,
        };
        assert_eq!(undo_acceptance_link(facts), link, "{facts:?}");
    }
}
