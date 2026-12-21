//! The Work Note (ADR 0144): one short sentence for the author in the argument `note` of a Tool
//! call of a Run of the author. It is not an argument of the Tool: the validation of the call
//! takes it out of the arguments, so no Tool effect and no research server gets it.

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

/// The arguments of a call of a Tool that declares the Work Note without `note`, and the Work
/// Note: the text of `note` when it has a character that is not white space. No `note` and a null
/// `note` give no Work Note. A `note` that is not a string does not fit, and the store cannot keep
/// U+0000.
pub(crate) fn take_work_note(
    mut arguments: Value,
) -> Result<(Value, Option<String>), IntakeRefusal> {
    let note = (arguments.as_object_mut()).and_then(|fields| fields.remove(WORK_NOTE));
    let note = match note {
        None | Some(Value::Null) => None,
        Some(Value::String(text)) if text.contains('\0') => {
            return Err(IntakeRefusal::UnstorableText);
        }
        Some(Value::String(text)) => (!text.trim().is_empty()).then_some(text),
        Some(_) => return Err(IntakeRefusal::Malformed),
    };
    Ok((arguments, note))
}
