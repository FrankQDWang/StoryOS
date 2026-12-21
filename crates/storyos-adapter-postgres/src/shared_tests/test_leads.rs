//! The forms that compute a test ID from a lead or a base.
//!
//! `scripts/verify-store-test-leads.py` refuses a lead that a test computes in another form, because
//! it cannot read the count of a loop or a list. Each function stops a test that reaches outside the
//! claim of the guard.

/// The prefix `lead + index`, one of the 8 prefixes of the Fixture lead `lead`.
pub(crate) fn lead_prefix(lead: u16, index: u16) -> String {
    assert!(
        index < 8,
        "the Fixture lead {lead:03x} has 8 prefixes, and {index} is outside them"
    );
    format!("{:03x}", lead + index)
}

/// The suffix `lead * 0x10 + index`, one of the 0x80 suffixes of the Fixture lead `lead`.
pub(crate) fn lead_suffix(lead: u16, index: u16) -> u16 {
    assert!(
        index < 0x80,
        "the Fixture lead {lead:03x} has 0x80 suffixes, and {index:#x} is outside them"
    );
    lead * 0x10 + index
}

/// The suffix `base + offset`, inside the 16-block of `base`.
pub(crate) fn block_suffix(base: u16, offset: u16) -> u16 {
    let suffix = base + offset;
    assert_eq!(
        suffix >> 4,
        base >> 4,
        "the suffix {suffix:04x} is outside the 16-block of {base:04x}"
    );
    suffix
}
