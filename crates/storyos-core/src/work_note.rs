//! The Work Note (ADR 0144): a short text for the author in the argument `note` of a Tool call of a Run of the
//! author: the start of the work, and then only news. It is not an argument of the Tool: the validation of
//! the call takes it out of the arguments, so no Tool effect and no research server gets it.

use serde_json::{Value, json};

use crate::IntakeRefusal;

/// The name of the argument.
pub const WORK_NOTE: &str = "note";

const DESCRIPTION: &str = "Write this argument first. At the first call of your work: one short sentence for the author, in \
the language of the author, that says what you will do. After that, only when you have news: one \
or two short sentences that say what you found, decided, or changed, and then what you do next. \
At each other call, and at each call after the first of one response: null.";

/// The strict JSON Schema of the argument.
pub(crate) fn declaration() -> Value {
    json!({"type": ["string", "null"], "description": DESCRIPTION})
}

/// The Work Note of the text of `note`, complete or started. A text of white space is none. The model can
/// write the word null as a text, and that is none from its first letter.
pub(crate) fn work_note(text: String) -> Option<String> {
    (!"null".starts_with(text.trim())).then_some(text)
}

/// The arguments of a call of a Tool that declares the Work Note without `note`, and the Work
/// Note. No `note` and a null `note` give no Work Note. A `note` that is not a string does not fit, and the store cannot keep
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
        Some(Value::String(text)) => work_note(text),
        Some(_) => return Err(IntakeRefusal::Malformed),
    };
    Ok((arguments, note))
}
