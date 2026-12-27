//! The checks that the routes share, and the digests of a request and of a secret.

use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256};

use super::*;

/// The text stays as it is: each stored Editor Session has a value that this profile made.
pub(super) const SESSION_BINDING_HMAC_PROFILE: &str =
    "storyos.project-command-challenge.session-binding.hmac-sha256.v1";

pub(super) fn validate_json_content_type(headers: &HeaderMap) -> Result<(), ApiError> {
    let mut values = headers.get_all(header::CONTENT_TYPE).iter();
    let content_type = values
        .next()
        .and_then(|value| value.to_str().ok())
        .and_then(|value| {
            (!value.trim_end().ends_with(';'))
                .then(|| value.parse::<mime::Mime>().ok())
                .flatten()
        });
    if values.next().is_some()
        || !content_type.is_some_and(|value| {
            value.type_() == mime::APPLICATION
                && (value.subtype() == mime::JSON || value.suffix() == Some(mime::JSON))
        })
    {
        return Err(problem(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_content_type",
            "The request must use one JSON content type.",
        ));
    }
    Ok(())
}

pub(super) fn secret_digest(secret: &[u8], profile: &str, parts: &[Vec<u8>]) -> String {
    let mut digest =
        Hmac::<Sha256>::new_from_slice(secret).expect("HMAC-SHA256 accepts a secret of any length");
    for part in std::iter::once(profile.as_bytes()).chain(parts.iter().map(Vec::as_slice)) {
        let length = u64::try_from(part.len()).expect("the length of a digest part must fit u64");
        digest.update(&length.to_be_bytes());
        digest.update(part);
    }
    hex_bytes(&digest.finalize().into_bytes())
}

pub(super) fn plain_digest(value: &[u8]) -> String {
    format!("sha256:{}", hex_bytes(&Sha256::digest(value)))
}

pub(super) fn hex_bytes(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut encoded = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        encoded.push(HEX[(byte >> 4) as usize] as char);
        encoded.push(HEX[(byte & 0x0f) as usize] as char);
    }
    encoded
}

pub(super) fn valid_command_digest(value: &contracts::DigestValue, command_kind: &str) -> bool {
    matches!(value.algorithm, contracts::DigestAlgorithm::Sha256)
        && value.profile == format!("storyos.command.{command_kind}.jcs.v1")
        && value.value_hex_lowercase.len() == 64
        && value
            .value_hex_lowercase
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub(super) fn canonical_digest(value: &contracts::DigestValue) -> String {
    format!(
        "{}:{}:{}",
        "sha256", value.profile, value.value_hex_lowercase
    )
}

pub(super) fn valid_uuid_v7(value: &str) -> bool {
    Uuid::parse_str(value)
        .is_ok_and(|uuid| uuid.get_version_num() == 7 && uuid.to_string() == value)
}
