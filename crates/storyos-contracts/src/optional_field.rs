//! The read of an optional field of a request.

use serde::Deserialize;

/// Reads an optional field that can be absent, but whose value cannot be null.
pub(crate) fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}
