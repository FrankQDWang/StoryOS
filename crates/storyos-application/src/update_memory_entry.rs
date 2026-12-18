//! The input and the settlement of the Update Memory Entry command (ADR 0132).

use std::convert::Infallible;

use storyos_core::{
    UpdateMemoryEntryConflict, UpdateMemoryEntryNoEffect, UpdateMemoryEntryRefusal,
};

use crate::{ActivityApplied, ProjectCommandSettlement, RefusableCommandError};

/// One change of the title and the text of a Memory Entry by the author.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UpdateMemoryEntryInput {
    pub memory_entry_id: String,
    /// The version of the entry that the page showed.
    pub expected_version: u64,
    pub title: String,
    pub text: String,
}

/// The version that an applied change wrote, and the Memory revision of the Project after it.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MemoryEntryChanged {
    pub memory_entry_id: String,
    pub version: u64,
    pub memory_revision: u64,
}

pub type UpdateMemoryEntrySettlement = ProjectCommandSettlement<
    ActivityApplied<MemoryEntryChanged>,
    UpdateMemoryEntryNoEffect,
    UpdateMemoryEntryConflict,
    Infallible,
>;

pub type UpdateMemoryEntryError = RefusableCommandError<UpdateMemoryEntryRefusal>;
