//! The zero-authority Receipt of a project command (ADR 0076).

use super::ReceiptRefs;

/// The Domain Receipt payload and references of a zero-authority outcome.
pub(crate) enum ZeroReceipt<Z> {
    /// The payload `{"reason": code}` and no references.
    Reason,
    /// The payload fields that the command observed, which the sequence completes with `reason`.
    Observed {
        fields: serde_json::Map<String, serde_json::Value>,
        refs: ReceiptRefs,
        effect: Z,
    },
    /// The payload `{"reason": code}`, and one Activity record at a position that the sequence
    /// allocates. `activity` is its complete payload, with its `kind`.
    Activity {
        effect: Z,
        activity: serde_json::Value,
    },
}
