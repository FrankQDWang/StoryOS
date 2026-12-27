use storyos_core::ProjectArchiveBuildRefusal;

use crate::{AdmittedProjectCommand, CanonicalSnapshot, ProjectScope, RefusableCommandError};

pub const PROJECT_EXPORT_ARCHIVE_PROFILE: &str = "storyos.project-export.v1";
pub const PROJECT_EXPORT_ARCHIVE_PATH_PROFILE: &str =
    "storyos.archive-path.utf8-nfc-unicode-16.0.0.v1";
pub const PROJECT_ARCHIVE_ZIP_MEDIA_TYPE: &str =
    "application/vnd.storyos.project-archive+zip; profile=\"storyos.project-export.v1\"";

/// The command-specific input of one exportProjectArchive.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExportProjectArchiveInput {
    /// The export identity of a first use. An exact retry returns the admitted identity.
    pub export_id: String,
}

/// The admitted Project Export Archive operation, its two profiles, and its pinned Snapshot.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ArchiveExportOperation {
    pub export_id: String,
    pub archive_profile: String,
    pub archive_path_profile: String,
    pub source_snapshot: CanonicalSnapshot,
}

pub type ExportProjectArchiveAdmission = AdmittedProjectCommand<ArchiveExportOperation>;

/// A refusal of exportProjectArchive before its Admission.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ArchiveExportRefusal {
    /// The exportable families cannot make a Project Export Archive.
    ArchiveBuild(ProjectArchiveBuildRefusal),
}

/// Each archive build refusal refuses the export before its Admission.
pub type ExportProjectArchiveError = RefusableCommandError<ArchiveExportRefusal>;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExportOperationProgress {
    pub project_scope: ProjectScope,
    pub export_id: String,
    pub archive_profile: String,
    pub archive_path_profile: String,
    pub source_snapshot: CanonicalSnapshot,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ExportOperationPage {
    pub project_scope: ProjectScope,
    pub export_id: String,
    pub archive_profile: String,
    pub archive_path_profile: String,
    pub source_snapshot: CanonicalSnapshot,
    pub immutable_root: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GetExportOperation {
    Missing,
    Expired,
    InProgress(Box<ExportOperationProgress>),
    Ready(Box<ExportOperationPage>),
    Failed(Box<ExportOperationProgress>),
    OutcomeUnknown(Box<ExportOperationProgress>),
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum VerifiedExportArchive {
    Missing,
    Expired,
    Unsettled,
    Ready(Vec<u8>),
    Refused(ProjectArchiveBuildRefusal),
}
