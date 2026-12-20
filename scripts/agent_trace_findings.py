"""Explain selected Agent Trace metadata locally. This code has no store or model connection."""


def reference(source, item=None):
    result = {"run_id": source["run_id"], "position": None}
    if item:
        result.update({key: item[key] for key in ("position", "attempt_id", "tool_call_id") if key in item})
    return result


def finding(kind, source, item, alternate, prior=None, **facts):
    return dict(kind=kind, **reference(source, item), reference=prior, facts=facts, alternative=alternate)


def call_findings(source):
    calls = {item["tool_call_id"]: item for item in source["calls"]}
    refused = {}
    for call in calls.values():
        operation = call["operation"]
        if call["state"] == "settled" and call["result"] == "missing":
            yield finding("missing_call_result", source, call,
                          "The result can be missing even when the Host confirmed an effect.",
                          operation=operation, state=call["state"], result=call["result"], effect=call["effect"])
        if call["state"] == "refused":
            first = refused.setdefault(operation, call)
            if first is not call:
                if operation is None:
                    yield finding("repeated_refusal_state", source, call,
                                  "These calls can request different operations. Only the refusal state matches.",
                                  reference(source, first), operation=None, state="refused")
                else:
                    yield finding("repeated_refusal", source, call,
                                  "Different requests to this Tool can fail for different reasons.",
                                  reference(source, first), operation=operation, state="refused")
        if operation is None:
            continue
        if call["same_read_as"] in calls:
            previous = calls[call["same_read_as"]]
            yield finding("repeated_read", source, call,
                          "An intentional check can read the same source again. Its contents can change.",
                          reference(source, previous), operation=operation, arguments="same_digest", state="settled")
        if call["multiple_refusals"]:
            yield finding("multiple_refusals", source, call,
                          "Several refusals were available. The model could have used any of them.",
                          operation=operation, state=call["state"])
        prior = call["prior_refusal_id"]
        if prior:
            original = reference(source, calls.get(prior))
            original["tool_call_id"] = prior
            corrected = call["state"] == "settled" and call["effect"] is not None
            yield finding("corrected_refusal" if corrected else "refusal_in_context", source, call,
                          "The later call can serve another purpose. The link shows available context.",
                          original, operation=operation, state=call["state"], effect=call["effect"],
                          digest_changed=call["argument_digest_changed"])


def attempt_findings(source):
    attempts = {item["attempt_id"]: item for item in source["attempts"]}
    for item in attempts.values():
        role = item["role"]
        related = item["related_attempt_id"]
        if role in ("retrieval", "late_retrieval", "successor"):
            prior = reference(source, attempts.get(related)) if related else None
            if prior:
                prior["attempt_id"] = related
            yield finding("successor" if role == "successor" else "recovery_read", source, item,
                          "The original response can still arrive. Count its reported usage only once.",
                          prior, role=role, dispatch=item["dispatch"], observation=item["observation"])
        if item["rebuilt"]:
            rejected = item["rebuilt_after"]
            prior = reference(source, attempts.get(rejected)) if rejected else None
            if prior:
                prior["attempt_id"] = rejected
            elif item["prior_attempt_id"] and item["prior_run_id"]:
                prior = dict(run_id=item["prior_run_id"], attempt_id=item["prior_attempt_id"], position=None)
            yield finding("rebuilt_input", source, item,
                          "A remote reference can expire while local evidence is still available.",
                          prior, role=role, dispatch=item["dispatch"])
        if item["request"] == "missing" or item["output"] == "missing":
            yield finding("missing_evidence", source, item,
                          "The operation can still be active or the Host can lack a copy.",
                          request=item["request"], output=item["output"], role=role, dispatch=item["dispatch"])
        if (item["output"] in ("partial", "unconfirmed", "unknown")
                or item["observation"] in ("incomplete", "unknown", "outcome_unknown")):
            yield finding("unconfirmed_output", source, item,
                          "A later Attempt can recover the response. This record alone cannot prove a stall.",
                          dispatch=item["dispatch"], observation=item["observation"], output=item["output"])


def growth(source, baseline=None):
    """Compare the same role. The left Run is a reference, not a predecessor."""
    by_step = {(item["position"], item["role"]): item for item in baseline["attempts"]} if baseline else {}
    previous = {}
    for item in source["attempts"]:
        role = item["role"]
        before = by_step.get((item["position"], role)) if baseline else previous.get(role)
        previous[role] = item
        if not before:
            continue
        old, new = before["usage"], item["usage"]
        measures = [("longer_gateway", "gateway_elapsed_us", before["gateway_elapsed_us"], item["gateway_elapsed_us"],
                     "A larger response can take longer. The gateway time does not locate a database wait.")]
        if old["kind"] == new["kind"] and new["kind"] in ("reported", "estimated"):
            measures.append(("input_growth", new["kind"] + "_input_tokens", old["input_tokens"], new["input_tokens"],
                             "A new input or a Tool result can add context."))
            if new["kind"] == "reported":
                measures.append(("usage_growth", "reported_tokens", old["input_tokens"] + old["output_tokens"],
                                 new["input_tokens"] + new["output_tokens"],
                                 "A longer answer can require more tokens."))
        for kind, metric, start, end, alternate in measures:
            if start and end is not None and end >= 2 * start:
                yield finding(kind, source, item, alternate, reference(baseline or source, before),
                              role=role, metric=metric, before=start, after=end)


def report(source, after, findings):
    gaps = []
    if after is not None:
        gaps.append("earlier_steps")
    if source["next_step"] is not None:
        gaps.append("later_steps")
    if source["next_call"]:
        gaps.append("later_calls")
    attempts = source["attempts"]
    missing = []
    if source["evidence"] == "missing":
        missing.append("outcome_or_result")
    if not attempts:
        missing.append("attempts")
    for field in ("request", "output"):
        if any(item[field] == "missing" for item in attempts):
            missing.append(field)
    if source["task_outcome"] == "step_limit" and not source["limit_attempt_id"]:
        missing.append("ending_attempt")
    if any(item["role"] in ("retrieval", "late_retrieval", "successor") and not item["related_attempt_id"]
           for item in attempts):
        missing.append("recovery_link")
    if any(item["gateway_elapsed_us"] is None for item in attempts):
        missing.append("gateway_time")
    if any(not call["operation"] or not call["attempt_id"] or call["result"] == "missing" for call in source["calls"]):
        missing.append("call_evidence")
    reported = {item["attempt_id"]: item["usage"] for item in attempts if item["usage"]["kind"] == "reported"}
    if any(item["usage"]["kind"] != "reported" and item["role"] not in
           ("retrieval", "late_retrieval", "abort", "successor_abort") for item in attempts):
        missing.append("reported_usage")
    positions = [item["position"] for item in findings]
    positions.extend(item["reference"]["position"] for item in findings if item["reference"]
                     and item["kind"] in ("repeated_refusal_state", "repeated_read", "repeated_refusal", "corrected_refusal", "refusal_in_context",
                                          "successor", "recovery_read", "rebuilt_input")
                     and item["reference"]["run_id"] == source["run_id"])
    first = min((position for position in positions if position is not None), key=int, default=None)
    return dict(run_id=source["run_id"], run_kind=source["run_kind"], state=source["state"],
                outcome=source["task_outcome"], evidence=source["evidence"], assessment=source["assessment"],
                result_kinds=source.get("result_kinds", []), first_observed_step=first, scope="selected_window",
                after=after, next_step=source["next_step"], next_call=source["next_call"],
                gaps=gaps, missing=missing, attempts=len(attempts), calls=len(source["calls"]),
                reported_attempts=len(reported),
                reported_input_tokens=sum(u["input_tokens"] for u in reported.values()) if reported else None,
                reported_output_tokens=sum(u["output_tokens"] for u in reported.values()) if reported else None)


def explain(record, sources):
    runs, findings = [], []
    for index, source in enumerate(sources):
        items = list(call_findings(source)) + list(attempt_findings(source))
        if source["run_kind"] == "memory_capture" and source["task_outcome"] == "step_limit":
            end = next((attempt for attempt in source["attempts"]
                        if attempt["attempt_id"] == source["limit_attempt_id"]), None)
            items.append(finding("capture_step_limit", source, end,
                                 "The model can use the available steps for reads or refused calls.",
                                 state=source["state"], outcome="step_limit", accepted_observations=0))
        items.extend(growth(source))
        if index:
            items.extend(growth(source, sources[0]))
        runs.append(report(source, record.get("after"), items))
        findings.extend(items)
    basis = "same_role_previous_position"
    if len(sources) == 2:
        basis += ",right_against_left_at_same_position_and_role"
    record["explanation"] = dict(basis=basis, database_wait="unknown", runs=runs, findings=findings)


def fields(values):
    parts = []
    for name, value in values.items():
        if isinstance(value, list):
            value = ",".join(value) or "-"
        elif isinstance(value, bool):
            value = str(value).lower()
        parts.append(f"{name}={value if value is not None else 'unknown'}")
    return " ".join(parts)


def lines(explanation):
    yield f"explanation basis={explanation['basis']} database_wait={explanation['database_wait']}"
    for run in explanation["runs"]:
        yield "assessment " + fields(run)
    for item in explanation["findings"]:
        ref = item["reference"]
        previous = " reference " + fields(ref) if ref else ""
        current = {key: value for key, value in item.items() if key not in ("reference", "facts", "alternative")}
        yield "finding " + fields(current) + " " + fields(item["facts"]) + previous + " alternative=" + item["alternative"]


def observe(record, previous, elapsed_us):
    """One reader interval on the same connection. The view can omit other work."""
    visible = {key: value for key, value in record.items() if key not in ("snapshot", "gaps")}
    findings = []
    if record["snapshot"] == "refresh" and record["state"] == "claimed" and visible == previous:
        findings.append(finding("quiet_view", record, None,
                                "A model exchange can still be in progress. Work outside this window can also continue.",
                                reader_interval_us=elapsed_us, state=record["state"], equal_snapshots=True))
    record["explanation"] = dict(basis="reader_interval", database_wait="unknown", runs=[], findings=findings)
    return visible
