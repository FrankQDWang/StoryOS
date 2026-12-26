use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum SourceSnapshotKind {
    SearchResult,
    Page,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum SourceGapReason {
    Failed,
    Empty,
    Missing,
    Unattributed,
}

/// One immutable Source Snapshot revision, with no captured text.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SourceSnapshotInspect {
    pub source_snapshot_id: String,
    pub tool_call_id: String,
    pub kind: SourceSnapshotKind,
    // The URL that the server reported: the Evidence Locator.
    pub locator: String,
    pub title: Option<String>,
    pub published: Option<String>,
    pub captured_at: String,
    pub content_digest: String,
    // The byte length of the stored text, at most 256 KiB. StoryOS never cuts a source.
    pub text_bytes: String,
    // The byte offset of the text in the exact result text of its ToolCall. The text is exactly
    // the `text_bytes` bytes at this offset.
    pub result_offset: String,
}

/// One requested URL with no Snapshot. A research synthesis can cite it to report what is not available.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct SourceGapInspect {
    pub source_gap_id: String,
    pub tool_call_id: String,
    pub locator: String,
    pub reason: SourceGapReason,
    pub recorded_at: String,
    // The byte span of the result line that gives the Gap, in the exact result text of its
    // ToolCall. Both are null when no line gives the Gap.
    pub result_offset: Option<String>,
    pub result_bytes: Option<String>,
}

/// One research ToolCall whose outcome is not known. It has no Snapshot and no Gap.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize, TS)]
#[serde(deny_unknown_fields)]
pub struct UnknownResearchCallInspect {
    pub tool_call_id: String,
    // The function request Decision that asked for the call.
    pub decision_id: String,
    pub call: crate::ToolCallInspect,
    // True when a terminal answer arrived after the fence of the call (the class `partial`). It is
    // evidence only.
    pub late_result: bool,
}
