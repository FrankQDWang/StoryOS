use super::{UndoRejectionLink, UndoRejectionLinkFacts, undo_rejection_link};

#[test]
fn an_undo_of_a_rejection_opens_the_operations_again_unless_one_fact_forbids_it() {
    use UndoRejectionLink::{NoCard, Reopen};
    let rows = [
        // (head open, source Run replaced, Reversal Proposal, reservation blocked) → link
        ((true, false, false, false), Reopen),
        ((true, false, true, false), Reopen),
        ((true, true, true, false), Reopen),
        ((true, true, false, false), NoCard),
        ((false, false, false, false), NoCard),
        ((false, true, true, false), NoCard),
        ((true, false, false, true), NoCard),
        ((true, true, true, true), NoCard),
    ];
    for ((head_open, source_run_replaced, reversal, reservation_blocked), link) in rows {
        let facts = UndoRejectionLinkFacts {
            head_open,
            source_run_replaced,
            reversal,
            reservation_blocked,
        };
        assert_eq!(undo_rejection_link(facts), link, "{facts:?}");
    }
}
