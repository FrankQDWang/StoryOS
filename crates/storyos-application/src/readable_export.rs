use std::collections::BTreeSet;
use std::future::Future;

use storyos_core::{
    FirstLine, ManuscriptBlock, ReadableExportChapter, ReadableExportVolume, readable_chapter_body,
};

use crate::{
    AdmittedProjectCommand, CanonicalSnapshot, CanonicalTreeFacts, ManuscriptSearchChapterFact,
    ProjectReadError, ProjectScope, RefusableCommandError,
};

/// The command-specific input of one exportHumanReadableManuscript.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExportHumanReadableManuscriptInput {
    /// The export identity of a first use. An exact retry returns the admitted identity.
    pub export_id: String,
    pub extent: ReadableExportExtent,
}

/// The Chapters that one human-readable export writes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ReadableExportExtent {
    EachChapter,
    /// The Chapters of the author's selection, which the export writes in the order of the tree.
    /// Each id has the canonical form of the live tree.
    SelectedChapters(Vec<String>),
}

/// The selection does not name a set of live Chapters of the Project: it is empty, it names a
/// Chapter two times, or it names a Chapter that the live tree does not have.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReadableExportSelectionChanged;

/// A selection that is not a set of live Chapters refuses the export before its Admission.
pub type ExportHumanReadableManuscriptError = RefusableCommandError<ReadableExportSelectionChanged>;

/// The live tree with only the Chapters of `extent`, and only the Volumes that keep a Chapter.
pub fn tree_of_readable_export_extent(
    tree: CanonicalTreeFacts,
    extent: &ReadableExportExtent,
) -> Result<CanonicalTreeFacts, ReadableExportSelectionChanged> {
    let ids = match extent {
        ReadableExportExtent::EachChapter => return Ok(tree),
        ReadableExportExtent::SelectedChapters(ids) => ids,
    };
    // A Chapter that the selection names two times makes the set smaller than the selection.
    let selected: BTreeSet<&str> = ids.iter().map(String::as_str).collect();
    if selected.is_empty() || selected.len() != ids.len() {
        return Err(ReadableExportSelectionChanged);
    }
    let mut kept = 0;
    let volumes: Vec<_> = tree
        .volumes
        .into_iter()
        .filter_map(|mut volume| {
            volume
                .chapters
                .retain(|chapter| selected.contains(chapter.chapter_id.as_ref()));
            kept += volume.chapters.len();
            (!volume.chapters.is_empty()).then_some(volume)
        })
        .collect();
    if kept != selected.len() {
        return Err(ReadableExportSelectionChanged);
    }
    Ok(CanonicalTreeFacts { volumes, ..tree })
}

/// The admitted human-readable export operation and its pinned Snapshot.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ReadableExportOperation {
    pub export_id: String,
    pub source_snapshot: CanonicalSnapshot,
}

pub type ExportHumanReadableManuscriptAdmission = AdmittedProjectCommand<ReadableExportOperation>;

/// Join live tree titles with canonical Block facts. A live Chapter without a
/// loadable payload is an explicit gap, never invented prose. The body of a Chapter has the
/// first line of each paragraph, with `default` for a paragraph with no value (profile v2).
pub fn readable_volumes_from_canonical_facts(
    tree: &CanonicalTreeFacts,
    chapters: &[ManuscriptSearchChapterFact],
    default: FirstLine,
) -> Vec<ReadableExportVolume> {
    tree.volumes
        .iter()
        .map(|volume| ReadableExportVolume {
            title: volume.title.clone(),
            chapters: volume
                .chapters
                .iter()
                .map(|chapter| ReadableExportChapter {
                    title: chapter.title.clone(),
                    body: chapters.iter().find_map(|fact| {
                        (fact.chapter_id == chapter.chapter_id).then(|| {
                            let blocks = fact
                                .blocks
                                .iter()
                                .map(|block| ManuscriptBlock {
                                    manuscript_block_id: block.manuscript_block_id.clone(),
                                    block_kind: block.block_kind.clone(),
                                    text: block.text.clone(),
                                    first_line: block.first_line,
                                })
                                .collect::<Vec<_>>();
                            readable_chapter_body(&blocks, default)
                        })
                    }),
                })
                .collect(),
        })
        .collect()
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HumanReadableManuscriptExportProgress {
    pub project_scope: ProjectScope,
    pub export_id: String,
    pub export_profile: String,
    pub source_snapshot: CanonicalSnapshot,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HumanReadableManuscriptExportPage {
    pub project_scope: ProjectScope,
    pub export_id: String,
    pub export_profile: String,
    pub content_sha256: String,
    pub manuscript_utf8: String,
    pub source_snapshot: CanonicalSnapshot,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GetHumanReadableManuscriptExport {
    Missing,
    Expired,
    InProgress(Box<HumanReadableManuscriptExportProgress>),
    Ready(Box<HumanReadableManuscriptExportPage>),
    Failed(Box<HumanReadableManuscriptExportProgress>),
    OutcomeUnknown(Box<HumanReadableManuscriptExportProgress>),
}

/// Reads one human-readable export under already authenticated exact Scope.
pub trait HumanReadableManuscriptExportReader: Sync {
    fn read_human_readable_manuscript_export(
        &self,
        scope: &ProjectScope,
        export_id: &str,
    ) -> impl Future<Output = Result<GetHumanReadableManuscriptExport, ProjectReadError>> + Send;
}

pub async fn get_human_readable_manuscript_export(
    reader: &impl HumanReadableManuscriptExportReader,
    scope: &ProjectScope,
    export_id: &str,
) -> Result<GetHumanReadableManuscriptExport, ProjectReadError> {
    reader
        .read_human_readable_manuscript_export(scope, export_id)
        .await
}

#[cfg(test)]
#[path = "readable_export_tests.rs"]
mod tests;
