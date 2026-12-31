use super::{
    RequestInput, RequestInputFacts, RequestInputItem as Item, ToolOutputOrigin, request_input,
};
use crate::{NO_FUNCTION_CALL_FACTS, NO_FUNCTION_CALL_INPUT, PriorInput, PriorResponseCalls};

use ToolOutputOrigin::{EarlierStep, PriorResponse};

const CURRENT: Item = Item::CurrentInput {
    replaces_earlier: false,
};
const REPLACED: Item = Item::CurrentInput {
    replaces_earlier: true,
};

/// The facts of a request with a prior response, the current input that it read, and no output.
fn continuation() -> RequestInputFacts {
    RequestInputFacts {
        names_prior_response: true,
        prior_input: PriorInput::Current,
        prior_response: PriorResponseCalls::Other,
        output_origins: Vec::new(),
        unexecuted_calls: 0,
        context_full_input_only: Vec::new(),
        earlier_turns: false,
        changed_chapters: false,
        probe: false,
    }
}

/// The facts of a request with no prior response.
fn full_input() -> RequestInputFacts {
    RequestInputFacts {
        names_prior_response: false,
        ..continuation()
    }
}

/// The value of a request with these items, no Context item, and no earlier turns.
fn value(items: Vec<Item>) -> RequestInput {
    RequestInput {
        items,
        context_items: Vec::new(),
        earlier_turns: false,
    }
}

/// The marks of three Context items: the second is a `full_input_only` item.
fn marked_context() -> Vec<bool> {
    vec![false, true, false]
}

#[test]
fn each_case_of_the_facts_gives_its_input_items() {
    let cases = [
        // Form 1: the Host sentence takes the place of the outputs and of the current input.
        (
            "host sentence",
            RequestInputFacts {
                prior_response: PriorResponseCalls::NoFunctionCall,
                output_origins: vec![EarlierStep],
                ..continuation()
            },
            value(vec![Item::HostSentence(NO_FUNCTION_CALL_INPUT)]),
        ),
        (
            "host sentence of the last RunStep",
            RequestInputFacts {
                prior_response: PriorResponseCalls::NoFunctionCallInLastStep,
                ..continuation()
            },
            value(vec![Item::HostSentence(NO_FUNCTION_CALL_FACTS)]),
        ),
        // Form 2: no Tool output.
        ("no tool output", continuation(), value(vec![CURRENT])),
        // Form 3: only the outputs of the calls of the prior response.
        (
            "prior response with outputs",
            RequestInputFacts {
                output_origins: vec![EarlierStep, PriorResponse, PriorResponse],
                ..continuation()
            },
            value(vec![Item::CallOutput(1), Item::CallOutput(2)]),
        ),
        // Form 4: the full input sends each call and each output.
        (
            "full input with outputs",
            RequestInputFacts {
                output_origins: vec![EarlierStep, EarlierStep],
                ..full_input()
            },
            value(vec![
                CURRENT,
                Item::FunctionCall(0),
                Item::FunctionCall(1),
                Item::CallOutput(0),
                Item::CallOutput(1),
            ]),
        ),
        (
            "prior response of an earlier Run",
            RequestInputFacts {
                prior_response: PriorResponseCalls::EarlierRun,
                output_origins: vec![PriorResponse],
                ..continuation()
            },
            value(vec![CURRENT, Item::CallOutput(0)]),
        ),
        (
            "replaced input with outputs",
            RequestInputFacts {
                prior_input: PriorInput::Replaced,
                output_origins: vec![PriorResponse],
                ..continuation()
            },
            value(vec![REPLACED, Item::CallOutput(0)]),
        ),
        (
            "replaced input with the host sentence",
            RequestInputFacts {
                prior_input: PriorInput::Replaced,
                prior_response: PriorResponseCalls::NoFunctionCall,
                ..continuation()
            },
            value(vec![REPLACED, Item::HostSentence(NO_FUNCTION_CALL_INPUT)]),
        ),
        (
            "unexecuted calls with outputs",
            RequestInputFacts {
                output_origins: vec![PriorResponse],
                unexecuted_calls: 2,
                ..continuation()
            },
            value(vec![
                Item::CallOutput(0),
                Item::UnexecutedCallOutput(0),
                Item::UnexecutedCallOutput(1),
            ]),
        ),
        (
            "unexecuted calls with no output",
            RequestInputFacts {
                unexecuted_calls: 1,
                ..continuation()
            },
            value(vec![CURRENT, Item::UnexecutedCallOutput(0)]),
        ),
        // The current input holds a `full_input_only` Context item only when the request names
        // no prior response.
        (
            "full_input_only item with a reference",
            RequestInputFacts {
                context_full_input_only: marked_context(),
                ..continuation()
            },
            RequestInput {
                context_items: vec![0, 2],
                ..value(vec![CURRENT])
            },
        ),
        (
            "full_input_only item with no reference",
            RequestInputFacts {
                context_full_input_only: marked_context(),
                ..full_input()
            },
            RequestInput {
                context_items: vec![0, 1, 2],
                ..value(vec![CURRENT])
            },
        ),
        // The current input holds the earlier turns that the prior response does not have, and a
        // probe sends none.
        (
            "earlier turns with a reference",
            RequestInputFacts {
                earlier_turns: true,
                ..continuation()
            },
            RequestInput {
                earlier_turns: true,
                ..value(vec![CURRENT])
            },
        ),
        (
            "earlier turns with no reference",
            RequestInputFacts {
                earlier_turns: true,
                ..full_input()
            },
            RequestInput {
                earlier_turns: true,
                ..value(vec![CURRENT])
            },
        ),
        (
            "earlier turns of a probe",
            RequestInputFacts {
                earlier_turns: true,
                context_full_input_only: marked_context(),
                probe: true,
                ..full_input()
            },
            RequestInput {
                context_items: vec![0, 1, 2],
                ..value(vec![CURRENT])
            },
        ),
        // The sentence of the changed Chapters comes last, and it does not send the current input again.
        (
            "changed Chapters with a reference",
            RequestInputFacts {
                output_origins: vec![PriorResponse],
                changed_chapters: true,
                ..continuation()
            },
            value(vec![Item::CallOutput(0), Item::ChangedChapters]),
        ),
        (
            "changed Chapters after a response with no function call",
            RequestInputFacts {
                prior_response: PriorResponseCalls::NoFunctionCall,
                changed_chapters: true,
                ..continuation()
            },
            value(vec![
                Item::HostSentence(NO_FUNCTION_CALL_INPUT),
                Item::ChangedChapters,
            ]),
        ),
        (
            "changed Chapters in a full input",
            RequestInputFacts {
                output_origins: vec![EarlierStep],
                changed_chapters: true,
                ..full_input()
            },
            value(vec![
                CURRENT,
                Item::FunctionCall(0),
                Item::CallOutput(0),
                Item::ChangedChapters,
            ]),
        ),
        (
            "no earlier turns and no Context item",
            full_input(),
            value(vec![CURRENT]),
        ),
    ];

    let actual: Vec<_> = (cases.iter())
        .map(|(name, facts, _)| (*name, request_input(facts)))
        .collect();
    let expected: Vec<_> = (cases.iter())
        .map(|(name, _, value)| (*name, value.clone()))
        .collect();
    assert_eq!(actual, expected);
}
