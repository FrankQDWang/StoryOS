use super::{RUN_CANCELLED_REFUSAL, TextCall, text_is_for_author};
use crate::ToolCallState::{self, Dispatched, Pending, Refused, Settled, Unknown};

const STOPPED: Option<&str> = Some(RUN_CANCELLED_REFUSAL);

fn call(
    function_name: &'static str,
    state: ToolCallState,
    refusal: Option<&'static str>,
) -> TextCall<'static> {
    TextCall {
        function_name,
        state,
        refusal,
        has_answer: false,
    }
}

#[test]
fn a_text_is_for_the_author_when_no_call_but_a_finish_that_would_end_the_run_comes_after_it() {
    for (case, calls, expected) in [
        ("no stored call", vec![], true),
        (
            "a settled finish",
            vec![call("finish", Settled, None)],
            true,
        ),
        (
            "a finish that waits",
            vec![call("finish", Pending, None)],
            true,
        ),
        (
            "a finish at a stop",
            vec![call("finish", Refused, STOPPED)],
            true,
        ),
        (
            "a finish beside a plan",
            vec![
                call("update_plan", Settled, None),
                call("finish", Settled, None),
            ],
            true,
        ),
        (
            "a finish beside a search at a stop",
            vec![
                call("web_search", Unknown, None),
                call("finish", Refused, STOPPED),
            ],
            true,
        ),
        (
            "a refused finish",
            vec![call("finish", Refused, Some("arguments_invalid"))],
            false,
        ),
        (
            "a finish beside a refused call",
            vec![
                call("propose_edit", Refused, Some("arguments_invalid")),
                call("finish", Settled, None),
            ],
            false,
        ),
        (
            "another call",
            vec![call("read_chapter", Dispatched, None)],
            false,
        ),
        (
            "another call at a stop",
            vec![call("read_chapter", Refused, STOPPED)],
            false,
        ),
        (
            "a stored finish with its answer in the arguments",
            vec![TextCall {
                has_answer: true,
                ..call("finish", Settled, None)
            }],
            false,
        ),
    ] {
        assert_eq!(text_is_for_author(&calls), expected, "{case}");
    }
}
