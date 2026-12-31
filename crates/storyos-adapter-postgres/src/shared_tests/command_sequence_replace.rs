//! The replacement of each match for the tests of the command sequence.

use storyos_application::{
    ChapterId, EditorSessionId, OpenChapter, ProjectCommandError, ProjectScope,
    ReplaceAllMatchesInput, ReplaceAllMatchesSettlement, ReplacementSource,
};
use storyos_contracts::CommandKind;

use crate::PostgresProjectReader;
use crate::shared_tests::command_sequence_acceptance::advance_chapter_head;
use crate::shared_tests::command_sequence_secondary_operation::chapter_blocks;
use crate::shared_tests::command_sequence_support::{
    CommandCall, Route, issued, two_chapter_writer,
};
use crate::shared_tests::command_sequence_undo::edit_in_chapter_of;
use crate::statement_cache::Client;

pub(crate) const REPLACE_ALL_MATCHES: Route = Route {
    kind: CommandKind::ReplaceAllMatches,
    method: storyos_contracts::REPLACE_ALL_MATCHES_METHOD,
    path: storyos_contracts::REPLACE_ALL_MATCHES_PATH,
    schema: storyos_contracts::REPLACE_ALL_MATCHES_REQUEST_SCHEMA_ID,
};

/// The text that the fixtures replace, and the new text. The new text contains the old one.
pub(crate) const OLD_NAME: &str = "林舟";
pub(crate) const NEW_NAME: &str = "林舟远";

pub(crate) async fn replace_all_matches(
    store: &PostgresProjectReader,
    call: &CommandCall<ReplaceAllMatchesInput>,
) -> Result<ReplaceAllMatchesSettlement, ProjectCommandError> {
    store.replace_all_matches(&call.envelope, &call.input).await
}

/// Moves the Chapter to a new Revision whose first Block has `text`. Returns that Revision.
pub(crate) async fn write_first_block(
    store: &PostgresProjectReader,
    admin: &Client,
    scope: &ProjectScope,
    chapter_id: &str,
    text: &str,
) -> String {
    let chapter = ChapterId::new(chapter_id.to_owned());
    let OpenChapter::Found(opened) = store.open_chapter(scope, &chapter).await.unwrap() else {
        panic!("the Chapter must open");
    };
    let mut blocks = chapter_blocks(store, scope, chapter_id).await;
    blocks[0].1 = text.to_owned();
    advance_chapter_head(admin, opened.revision_id.as_ref(), &blocks).await
}

/// A new Project whose open Chapter A and Chapter B have the name, and its Editor Session. Returns
/// the Scope, the two Chapters, and the Editor Session.
pub(crate) async fn named_manuscript(
    store: &PostgresProjectReader,
    admin: &Client,
    base: u16,
) -> (ProjectScope, [String; 2], String) {
    let (scope, chapter_a, chapter_b, _, session) = two_chapter_writer(store, base).await;
    let text = format!("{OLD_NAME}看{OLD_NAME}");
    let head = write_first_block(store, admin, &scope, &chapter_a, &text).await;
    write_first_block(store, admin, &scope, &chapter_b, OLD_NAME).await;
    edit_in_chapter_of(admin, &session, &head).await;
    (scope, [chapter_a, chapter_b], session)
}

/// The replacement of the name in the Project of `session`.
pub(crate) async fn replacement(
    store: &PostgresProjectReader,
    scope: &ProjectScope,
    session: &str,
    suffix: u16,
    (text, replacement): (&str, &str),
) -> CommandCall<ReplaceAllMatchesInput> {
    let input = ReplaceAllMatchesInput {
        editor_session_id: EditorSessionId::new(session),
        source: ReplacementSource::Search {
            pair: storyos_core::ReplacementPair {
                text: text.to_owned(),
                replacement: replacement.to_owned(),
            },
            choices: Vec::new(),
        },
    };
    issued(store, scope, suffix, &REPLACE_ALL_MATCHES, input).await
}

/// One applicable replacement in the two Chapters of a new Project.
pub(crate) async fn replace_all_matches_call(
    store: &PostgresProjectReader,
    admin: &Client,
    base: u16,
) -> CommandCall<ReplaceAllMatchesInput> {
    let (scope, _, session) = named_manuscript(store, admin, base).await;
    replacement(store, &scope, &session, base + 9, (OLD_NAME, NEW_NAME)).await
}
