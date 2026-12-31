//! The inputs and settlements of the decisions about a replacement suggestion (ADR 0170).

use std::convert::Infallible;

use storyos_core::{
    ChooseReplacementPlaceConflict, ChooseReplacementPlaceNoEffect, ReplacementDecisionRefusal,
};

use crate::{ActionApplied, ActivityApplied, ProjectCommandSettlement};

/// The refusal of the suggestion of one `propose_replacement` call.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RefuseReplacementInput {
    pub tool_call_id: String,
}

pub type RefuseReplacementSettlement =
    ProjectCommandSettlement<ActionApplied<()>, Infallible, Infallible, ReplacementDecisionRefusal>;

/// The side of one place, as `readReplacementPlaces` gives the place.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChooseReplacementPlaceInput {
    pub tool_call_id: String,
    pub chapter_id: String,
    pub manuscript_block_id: String,
    /// The digest of the text of the Block that the author sees.
    pub text_digest: String,
    /// The index of the place among the places of the Block.
    pub place: usize,
    pub change: bool,
}

pub type ChooseReplacementPlaceSettlement = ProjectCommandSettlement<
    ActivityApplied<()>,
    ChooseReplacementPlaceNoEffect,
    ChooseReplacementPlaceConflict,
    ReplacementDecisionRefusal,
>;
