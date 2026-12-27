use crate::ProjectScope;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CanonicalSnapshot {
    pub snapshot_id: String,
    pub project_activity_position: u64,
    pub replay_generation: u64,
    pub floor_position: u64,
    pub redaction_profile: String,
    pub schema_profile: String,
    pub created_at: String,
    pub expires_at: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SnapshotLookup {
    pub project_scope: ProjectScope,
    pub snapshot_id: String,
}

#[derive(Debug)]
pub enum SnapshotReadError {
    Expired,
    CursorTooOld,
    Unavailable(Box<dyn std::error::Error + Send + Sync>),
}

impl std::fmt::Display for SnapshotReadError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Expired => formatter.write_str("snapshot expired"),
            Self::CursorTooOld => formatter.write_str("activity cursor too old"),
            Self::Unavailable(source) => write!(formatter, "{source}"),
        }
    }
}

impl std::error::Error for SnapshotReadError {}
