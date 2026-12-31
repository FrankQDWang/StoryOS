//! The replacement script of the fake model (ADR 0170). Each line
//! `SCRIPT:propose_replacement <arguments>` of an author message gets one `propose_replacement` call
//! with its JSON arguments, one call in each request, in line order. After the last line, the request
//! gets a `finish` call with an empty answer, as the Host instructions say. A search script before the
//! lines runs first. An author message is short, so a place with the member `through` stands for each
//! place from its `match` to that number. The call identifiers are `call_propose_replacement_<n>`, from 1.

use serde_json::Value;
use storyos_application::CreateRequest;
use storyos_core::{ToolChoice, ToolOperation};

use crate::create_plan::FakeCreate;
use crate::research_plan::function_call;

const SCRIPT: &str = "SCRIPT:propose_replacement ";

/// The scripted response of `request`, or `None` when the usual script applies.
pub(crate) fn plan(request: &CreateRequest) -> Option<FakeCreate> {
    let mut lines = (request.author_message.lines())
        .filter_map(|line| line.strip_prefix(SCRIPT))
        .peekable();
    if lines.peek().is_none() || request.tool_choice == ToolChoice::None {
        return None;
    }
    let made = (request.tool_outputs.iter())
        .filter(|output| output.name == ToolOperation::ProposeReplacement.function_name())
        .count();
    let call = match lines.nth(made) {
        Some(arguments) => function_call(
            ToolOperation::ProposeReplacement,
            &format!("_{}", made + 1),
            &with_each_place(arguments),
        ),
        None => function_call(
            ToolOperation::Finish,
            "",
            &crate::tool_loop_plan::finish_with(request, ""),
        ),
    };
    Some(FakeCreate { items: vec![call] })
}

/// `arguments` with each place in the place of a range of them.
fn with_each_place(arguments: &str) -> String {
    let Ok(mut value) = serde_json::from_str::<Value>(arguments) else {
        return arguments.to_owned();
    };
    let sides = (value["pairs"].as_array_mut().into_iter().flatten())
        .filter_map(|pair| pair["places"].as_object_mut())
        .flat_map(|places| places.values_mut())
        .filter_map(Value::as_array_mut);
    for side in sides {
        *side = (side.iter())
            .flat_map(|place| {
                let first = place["match"].as_u64();
                let through = place["through"].as_u64();
                (0..=through.zip(first).map_or(0, |(last, first)| last - first)).map(move |after| {
                    let mut place = place.clone();
                    if let (Some(fields), Some(first), Some(_)) =
                        (place.as_object_mut(), first, through)
                    {
                        fields.remove("through");
                        fields.insert("match".to_owned(), (first + after).into());
                    }
                    place
                })
            })
            .collect();
    }
    value.to_string()
}
