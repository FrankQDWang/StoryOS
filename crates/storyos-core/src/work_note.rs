//! The Work Note (ADR 0144): one short sentence for the author in the argument `note` of a Tool
//! call of a Run of the author. It is not an argument of the Tool: the intake removes it, so no
//! Tool effect and no research server gets it.

use std::borrow::Cow;

use serde_json::{Value, json};

use crate::IntakeRefusal;

/// The name of the argument.
pub const WORK_NOTE: &str = "note";

const DESCRIPTION: &str = "Write this argument first. At the first call of your work and at the \
first call of each new part of the work: one short sentence for the author, in the language of \
the author, that says what this part of the work does. At each other call: null.";

/// The strict JSON Schema of the argument.
pub(crate) fn declaration() -> Value {
    json!({"type": ["string", "null"], "description": DESCRIPTION})
}

/// The Work Note of the stored arguments of a call: the text of `note` when it has a character
/// that is not white space.
pub fn work_note(arguments: &Value) -> Option<&str> {
    (arguments.get(WORK_NOTE).and_then(Value::as_str)).filter(|text| !text.trim().is_empty())
}

/// The arguments without `note`. A call with no `note` or with a null `note` is valid. A `note`
/// that is not a string does not fit, and the store cannot keep U+0000 in a `jsonb` value.
pub(crate) fn without_note(arguments: &Value) -> Result<Cow<'_, Value>, IntakeRefusal> {
    let Some(note) = arguments.get(WORK_NOTE) else {
        return Ok(Cow::Borrowed(arguments));
    };
    match note {
        Value::String(text) if text.contains('\0') => return Err(IntakeRefusal::UnstorableText),
        Value::String(_) | Value::Null => {}
        _ => return Err(IntakeRefusal::Malformed),
    }
    let mut stripped = arguments.clone();
    if let Some(fields) = stripped.as_object_mut() {
        fields.remove(WORK_NOTE);
    }
    Ok(Cow::Owned(stripped))
}

#[cfg(test)]
#[path = "work_note_tests.rs"]
mod tests;
