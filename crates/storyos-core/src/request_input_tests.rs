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

/// The value of a request that continues a prior response.
fn continued(items: Vec<Item>) -> RequestInput {
    RequestInput {
        items,
        full_input_only_items: false,
        earlier_turns: false,
    }
}

/// The value of a request with a full input that is no probe.
fn full(items: Vec<Item>) -> RequestInput {
    RequestInput {
        items,
        full_input_only_items: true,
        earlier_turns: true,
    }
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
            continued(vec![Item::HostSentence(NO_FUNCTION_CALL_INPUT)]),
        ),
        (
            "host sentence of the last RunStep",
            RequestInputFacts {
                prior_response: PriorResponseCalls::NoFunctionCallInLastStep,
                ..continuation()
            },
            continued(vec![Item::HostSentence(NO_FUNCTION_CALL_FACTS)]),
        ),
        // Form 2: no Tool output.
        ("no tool output", continuation(), continued(vec![CURRENT])),
        // Form 3: only the outputs of the calls of the prior response.
        (
            "prior response with outputs",
            RequestInputFacts {
                output_origins: vec![EarlierStep, PriorResponse, PriorResponse],
                ..continuation()
            },
            continued(vec![Item::CallOutput(1), Item::CallOutput(2)]),
        ),
        // Form 4: the full input sends each call and each output.
        (
            "full input with outputs",
            RequestInputFacts {
                output_origins: vec![EarlierStep, EarlierStep],
                ..full_input()
            },
            full(vec![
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
            continued(vec![CURRENT, Item::CallOutput(0)]),
        ),
        (
            "replaced input with outputs",
            RequestInputFacts {
                prior_input: PriorInput::Replaced,
                output_origins: vec![PriorResponse],
                ..continuation()
            },
            continued(vec![REPLACED, Item::CallOutput(0)]),
        ),
        (
            "replaced input with the host sentence",
            RequestInputFacts {
                prior_input: PriorInput::Replaced,
                prior_response: PriorResponseCalls::NoFunctionCall,
                ..continuation()
            },
            continued(vec![REPLACED, Item::HostSentence(NO_FUNCTION_CALL_INPUT)]),
        ),
        (
            "unexecuted calls with outputs",
            RequestInputFacts {
                output_origins: vec![PriorResponse],
                unexecuted_calls: 2,
                ..continuation()
            },
            continued(vec![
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
            continued(vec![CURRENT, Item::UnexecutedCallOutput(0)]),
        ),
        // A request with no prior response holds the full_input_only items and the earlier
        // turns. A probe holds no earlier turns.
        ("no prior response", full_input(), full(vec![CURRENT])),
        (
            "probe",
            RequestInputFacts {
                probe: true,
                ..full_input()
            },
            RequestInput {
                earlier_turns: false,
                ..full(vec![CURRENT])
            },
        ),
        (
            "probe with a prior response",
            RequestInputFacts {
                probe: true,
                ..continuation()
            },
            continued(vec![CURRENT]),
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
