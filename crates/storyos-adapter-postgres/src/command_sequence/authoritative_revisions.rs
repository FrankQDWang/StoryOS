//! The `AuthoritativeRevisions` settlement profile: one Author Action that gives new text to one or
//! more Chapters. Each changed Chapter has its own Authoritative Revision and Commit. The Author
//! Action, the Activity record, the session base, and the canonical Snapshot come one time.

use storyos_application::{
    AuthorCommandAdmissionIds, ChapterCommit, ProjectCommandEnvelope, ProjectCommandError,
    ProjectScope, RevisionsApplied,
};
use uuid::Uuid;

use super::authoritative_revision::{ActionDisposition, ChapterCommitIds, ChapterWrite};
use super::records::insert_activity_payload;
use super::revision_write::{write_chapter_commit, write_chapter_head};
use super::{CommitCounters, SettlementProfile, insert_author_action, unavailable};
use crate::command_replay::{CommandReplay, ReplayFault};
use crate::passage_index_work::{MarkedChapters, mark_passage_index_work};
use crate::snapshot::persist_canonical_snapshot;
use crate::statement_cache::{Client, together};

/// The Activity record of a replacement and of its Compensation.
pub(crate) const TEXT_REPLACED: &str = "manuscript_text_replaced";

/// One SQL value: the commits of the Receipt `receipt`, in their order, as `replayed_commits` reads
/// them.
macro_rules! receipt_commits {
    () => {
        "(SELECT jsonb_agg(jsonb_build_object(
                   'chapter_id', chapter_commit.manuscript_object_id::text,
                   'prior_revision_id', chapter_commit.prior_revision_id::text,
                   'revision_id', chapter_commit.resulting_revision_id::text,
                   'authoritative_commit_id', chapter_commit.authoritative_commit_id::text)
                 ORDER BY chapter_commit.authoritative_commit_sequence)
            FROM storyos.authoritative_commits AS chapter_commit
           WHERE (chapter_commit.owner_user_id, chapter_commit.project_id,
                  chapter_commit.receipt_id) =
                 (receipt.owner_user_id, receipt.project_id, receipt.receipt_id))"
    };
}
pub(crate) use receipt_commits;

/// The effect query of a command of the profile.
pub(crate) const REVISIONS_REPLAY_EFFECT: &str = concat!(
    "SELECT jsonb_build_object('commits', ",
    receipt_commits!(),
    ")::text
       FROM storyos.domain_receipts AS receipt
      WHERE receipt.owner_user_id = $1::text::uuid
        AND receipt.project_id = $2::text::uuid
        AND receipt.receipt_id = $3::text::uuid"
);

/// The scope sequences and identities of one Author Action that changes one or more Chapters.
pub(crate) struct RevisionsSequences {
    pub(crate) author_action_sequence: u64,
    pub(crate) project_activity_position: u64,
    project_activity_event_id: String,
    /// One for each changed Chapter, in the order of `RevisionsWrite::chapters`.
    commits: Vec<ChapterCommitIds>,
}

impl RevisionsSequences {
    /// New identities, and the next numbers of `counters`, for `chapters` changed Chapters.
    pub(crate) fn new(counters: &mut CommitCounters, chapters: usize) -> Self {
        Self {
            author_action_sequence: counters.next_action(),
            project_activity_position: counters.next_activity(),
            project_activity_event_id: Uuid::now_v7().to_string(),
            commits: (0..chapters)
                .map(|_| ChapterCommitIds::new(counters))
                .collect(),
        }
    }
}

/// The applied writes of one command of the profile. The profile writes every authority record.
pub(crate) struct RevisionsWrite<E> {
    pub(crate) effect: E,
    pub(crate) chapters: Vec<ChapterWrite>,
    pub(crate) disposition: ActionDisposition,
    /// The Editor Session whose base Snapshot moves when its Chapter has a new Revision.
    pub(crate) editor_session_id: String,
}

pub(crate) struct AuthoritativeRevisions;

impl SettlementProfile for AuthoritativeRevisions {
    type Sequences = RevisionsSequences;
    type Write<E: Send> = RevisionsWrite<E>;
    type Applied<E: Send> = RevisionsApplied<E>;
    type Input = ();

    fn commit_ids(sequences: &RevisionsSequences) -> Vec<String> {
        (sequences.commits.iter())
            .map(|commit| commit.authoritative_commit_id.clone())
            .collect()
    }

    fn revision_ids(sequences: &RevisionsSequences) -> Vec<String> {
        (sequences.commits.iter())
            .map(|commit| commit.revision_id.clone())
            .collect()
    }

    async fn persist<E: Send>(
        client: &Client,
        envelope: &ProjectCommandEnvelope,
        (): (),
        sequences: RevisionsSequences,
        write: RevisionsWrite<E>,
    ) -> Result<RevisionsApplied<E>, ProjectCommandError> {
        let RevisionsWrite {
            effect,
            chapters,
            disposition,
            editor_session_id,
        } = write;
        let position = sequences.project_activity_position;
        let author_action_sequence = sequences.author_action_sequence;
        let write = RevisionsWrite {
            effect: (),
            chapters,
            disposition,
            editor_session_id,
        };
        let commits = write_revisions(
            client,
            &envelope.project_scope,
            &envelope.ids,
            sequences,
            write,
        )
        .await?;
        Ok(RevisionsApplied {
            effect,
            commits,
            author_action_sequence,
            project_activity_position: position,
        })
    }

    fn replay<E: Send>(
        decode: impl FnOnce() -> Result<E, ReplayFault>,
        replay: &CommandReplay,
    ) -> Result<RevisionsApplied<E>, ReplayFault> {
        let commits = replayed_commits(replay.effect().fields())?;
        let author_action_sequence = replay
            .author_action_sequence
            .as_deref()
            .and_then(|sequence| sequence.parse().ok())
            .ok_or_else(damaged)?;
        if replay.project_activity_position == 0 {
            return Err(damaged());
        }
        Ok(RevisionsApplied {
            effect: decode()?,
            commits,
            author_action_sequence,
            project_activity_position: replay.project_activity_position,
        })
    }
}

fn damaged() -> ReplayFault {
    ReplayFault::Unavailable("the Authoritative Revisions are damaged".into())
}

/// The commits that the effect query read with `receipt_commits!`. An applied Receipt has one or more.
pub(crate) fn replayed_commits(
    effect: &serde_json::Map<String, serde_json::Value>,
) -> Result<Vec<ChapterCommit>, ReplayFault> {
    let stored = (effect.get("commits"))
        .and_then(serde_json::Value::as_array)
        .filter(|commits| !commits.is_empty())
        .ok_or_else(damaged)?;
    (stored.iter())
        .map(|commit| {
            let field = |key: &str| {
                (commit.get(key).and_then(serde_json::Value::as_str))
                    .map(str::to_owned)
                    .ok_or_else(damaged)
            };
            Ok(ChapterCommit {
                chapter_id: field("chapter_id")?,
                prior_revision_id: field("prior_revision_id")?,
                revision_id: field("revision_id")?,
                authoritative_commit_id: field("authoritative_commit_id")?,
            })
        })
        .collect()
}

/// Writes the new Revision and the Commit of each Chapter after the Domain Receipt, and then the
/// records that the Author Action has one time. The statements go in one group, and their count grows
/// only with the count of the changed Chapters.
pub(crate) async fn write_revisions(
    client: &Client,
    scope: &ProjectScope,
    ids: &AuthorCommandAdmissionIds,
    sequences: RevisionsSequences,
    write: RevisionsWrite<()>,
) -> Result<Vec<ChapterCommit>, ProjectCommandError> {
    let chapters = &write.chapters;
    if chapters.is_empty() || chapters.len() != sequences.commits.len() {
        return Err(unavailable(
            "the Revisions do not have one identity for each Chapter",
        ));
    }
    let changed: Vec<&str> = (chapters.iter())
        .map(|chapter| chapter.chapter_id.as_str())
        .collect();
    let each = || sequences.commits.iter().zip(chapters);
    let snapshot_id = Uuid::now_v7().to_string();
    let position = sequences.project_activity_position;
    let (heads, index_work, commits, action, activity, base, snapshot) = tokio::join!(
        biased;
        together(each().map(|(commit, chapter)| {
            write_chapter_head(client, scope, ids, commit, chapter)
        })),
        mark_passage_index_work(client, scope, MarkedChapters::Changed(&changed)),
        together(each().map(|(commit, chapter)| {
            write_chapter_commit(client, scope, ids, commit, chapter)
        })),
        insert_author_action(
            client,
            scope,
            sequences.author_action_sequence,
            &write.disposition,
            // The Receipt names the commits.
            /*authoritative_commit_id*/ None,
            &ids.receipt_id,
        ),
        insert_activity_payload(
            client,
            scope,
            &ids.receipt_id,
            "authoritative_applied",
            TEXT_REPLACED,
            (position, &sequences.project_activity_event_id),
            serde_json::json!({ "kind": TEXT_REPLACED, "chapter_ids": changed }),
        ),
        move_session_base(client, scope, &ids.receipt_id, &write.editor_session_id, &snapshot_id, position),
        persist_canonical_snapshot(client, scope, &snapshot_id, position),
    );
    heads.into_iter().collect::<Result<(), _>>()?;
    index_work.map_err(unavailable)?;
    commits.into_iter().collect::<Result<(), _>>()?;
    action?;
    activity?;
    base.map_err(unavailable)?;
    snapshot.map_err(unavailable)?;
    Ok(each()
        .map(|(commit, chapter)| ChapterCommit {
            chapter_id: chapter.chapter_id.clone(),
            prior_revision_id: chapter.prior_revision_id.clone(),
            revision_id: commit.revision_id.clone(),
            authoritative_commit_id: commit.authoritative_commit_id.clone(),
        })
        .collect())
}

/// Moves the base Snapshot of the Editor Session to the new Revision of its Chapter, also from an
/// earlier Revision (ADR 0107). The base of another Chapter stays.
async fn move_session_base(
    client: &Client,
    scope: &ProjectScope,
    receipt_id: &str,
    editor_session_id: &str,
    snapshot_id: &str,
    position: u64,
) -> Result<u64, tokio_postgres::Error> {
    client
        .execute(
            "UPDATE storyos.editor_session_base_snapshots AS snapshot
                SET snapshot_id = $5::text::uuid,
                    authoritative_revision_id = commit.resulting_revision_id,
                    project_activity_position = $6::text::numeric,
                    created_at = clock_timestamp()
               FROM storyos.authoritative_commits AS commit
              WHERE (commit.owner_user_id, commit.project_id, commit.receipt_id) =
                    ($1::text::uuid, $2::text::uuid, $3::text::uuid)
                AND (snapshot.owner_user_id, snapshot.project_id, snapshot.editor_session_id,
                     snapshot.chapter_object_id) =
                    (commit.owner_user_id, commit.project_id, $4::text::uuid,
                     commit.manuscript_object_id)",
            &[
                &scope.owner_user_id.as_ref(),
                &scope.project_id.as_ref(),
                &receipt_id,
                &editor_session_id,
                &snapshot_id,
                &position.to_string(),
            ],
        )
        .await
}
