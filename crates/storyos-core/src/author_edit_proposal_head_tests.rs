use super::{OpenProposalFacts, author_edit_needs_head};

#[test]
fn an_edit_needs_each_named_proposal_and_each_one_that_it_can_change() {
    // An edit of the Chapter that names its Blocks, beside a Proposal for another Block.
    let apart = OpenProposalFacts {
        is_named: false,
        is_beside_candidate: false,
        is_block_edit: true,
        names_blocks: true,
        changes_its_block: false,
    };
    let rows = [
        ("another Block", apart, false),
        (
            "another Block, and named",
            OpenProposalFacts {
                is_named: true,
                ..apart
            },
            true,
        ),
        (
            "the same Block",
            OpenProposalFacts {
                changes_its_block: true,
                ..apart
            },
            true,
        ),
        (
            "an edit with no Block name",
            OpenProposalFacts {
                names_blocks: false,
                ..apart
            },
            true,
        ),
        (
            "a Reversal",
            OpenProposalFacts {
                is_block_edit: false,
                ..apart
            },
            true,
        ),
        (
            "a Reversal beside the candidate of the edit",
            OpenProposalFacts {
                is_beside_candidate: true,
                is_block_edit: false,
                ..apart
            },
            false,
        ),
        (
            "a candidate edit with no Block name",
            OpenProposalFacts {
                is_beside_candidate: true,
                names_blocks: false,
                ..apart
            },
            false,
        ),
        (
            "beside the candidate of the edit, and named",
            OpenProposalFacts {
                is_named: true,
                is_beside_candidate: true,
                ..apart
            },
            true,
        ),
    ];
    for (name, proposal, needed) in rows {
        assert_eq!(author_edit_needs_head(proposal), needed, "{name}");
    }
}
