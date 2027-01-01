"""The manuscript evidence of one Run: its text form, the path of one Block, and the check of claims."""

import json
import re


def numbers(ranges):
    """The Block numbers of a text such as `1-3,7`."""
    found = set()
    for part in filter(None, ranges.split(",")):
        first, _, last = part.partition("-")
        found.update(range(int(first), int(last or first) + 1))
    return found


def fields(item, names):
    return " ".join(f"{name}={'-' if item[name] is None else item[name]}" for name in names)


GIVEN = ("new", "overlap_in_batch", "repeat_of_opening", "repeat_of_earlier_call", "repeat_of_earlier_run", "reread")


def delivery(call):
    sent = call["delivery"]
    if sent is None:
        return "delivery=none"
    return (f"delivery={sent['request']} request_position={sent['position']} request_attempt_id={sent['attempt_id'] or '-'} "
            f"form={sent['form']} kept_result_tokens={sent['kept_result_tokens'] or '-'} later_requests={sent['later_requests']}")


def evidence(record):
    """Each count of text is a count of characters that the Host made, and it is no count of billed tokens."""
    scope, first, cost = record["scope"], record["first_paragraph"], record["cost"]
    lines = [f"manuscript_evidence {record['project_id']}/{record['run_id']} {record['run_kind']} {record['state']} "
             f"model_turns={record['model_turns']} continued_runs={record['continued_runs']}",
             "scope " + fields(scope, ("manuscript", "current_chapter_id", "current_revision_id"))]
    lines += ["request " + fields(item, ("position", "attempt_id", "request")) for item in record["requests"]]
    lines += ["opening " + fields(item, ("position", "chapter_id", "revision_id", "blocks", "chars"))
              for item in record["opening"]]
    for call in record["calls"]:
        name = call["tool_call_id"]
        lines.append(f"call {call['position']}/{call['call_position']} {name} "
                     + fields(call, ("attempt_id", "operation", "state", "refusal", "omission_record"))
                     + f" {delivery(call)} expands={','.join(call['expands']) or '-'}")
        for item in call["returned"]:
            place = fields(item, ("chapter_id", "revision_id"))
            if item["blocks"]:
                lines.append(f"returned {name} {place} blocks={item['blocks']}")
            lines += [f"cut {name} {place} " + fields(part, ("block", "first_char", "chars", "block_chars"))
                      for part in item["parts"]]
        lines += [f"omitted {name} " + fields(item, ("chapter_id", "revision_id", "reason", "blocks"))
                  for item in call["omitted"]]
        if call["omitted_unnamed"]:
            lines.append(f"omitted {name} unnamed_blocks={call['omitted_unnamed']}")
        lines.append(f"given_chars {name} " + fields(call["given"], GIVEN))
    lines += [f"batch_chars {item['position']} " + fields(item, ("attempt_id", "calls")) + " " + fields(item["given"], GIVEN)
              for item in record["batches"]]
    lines += [f"missing_revision {revision}" for revision in record["missing_revisions"]]
    lines += ["draft " + fields(item, ("position", "attempt_id", "tool_call_id", "proposal_id", "chapter_id",
                                       "base_revision_id", "block")) for item in record["drafts"]]
    cited = record["citations"]
    lines.append(f"citation manuscript={cited['manuscript']}")
    lines += ["citation memory " + fields(item, ("memory_entry_id", "version", "source", "sentence_found"))
              for item in cited["memory"]]
    lines += ["citation research " + fields(item, ("research_artifact_id", "claim", "kind", "source_id"))
              for item in cited["research"]]
    lines.append("first_paragraph " + fields(first, ("start", "end", "change_us", "answer_us")))
    lines.append("usage reported " + fields(cost["reported"], ("requests", "input_tokens", "output_tokens"))
                 + " " + fields(cost, ("cached_input_tokens", "cached_requests")))
    lines.append("usage estimated " + fields(cost["estimated"], ("requests", "input_tokens", "output_tokens")))
    lines.append("usage unknown " + f"requests={cost['unknown_requests']} of={cost['model_requests']}")
    lines.append(f"charge {cost['charge'] or 'unknown'} basis={cost['charge_basis']}")
    lines += ["claim " + fields(item, ("id", "delivery", "tool_call_id", "source", "draft", "claim"))
              for item in record.get("claims", [])]
    return "\n".join(lines)


def block_path(record, chapter, block):
    """What happened to the Block number `block` of `chapter`, in the order of the Run. A change of the Chapter can
    give the number to another Block, so each event names its Revision."""
    events, holders = [], []

    def add(stage, item, **more):
        events.append(dict(stage=stage, position=item["position"], **more))

    for position in sorted({item["position"] for name in ("opening", "calls", "drafts") for item in record[name]}):
        for item in record["opening"]:
            if item["position"] == position and item["chapter_id"] == chapter and block <= item["blocks"]:
                add("opening", item, revision_id=item["revision_id"])
        for call in record["calls"]:
            if call["position"] != position:
                continue
            base, stages = dict(tool_call_id=call["tool_call_id"], attempt_id=call["attempt_id"]), []
            for item in call["returned"]:
                if item["chapter_id"] != chapter:
                    continue
                if block in numbers(item["blocks"]):
                    stages.append(("returned", dict(revision_id=item["revision_id"])))
                stages += [("cut", dict(revision_id=item["revision_id"], first_char=part["first_char"],
                                        chars=part["chars"], block_chars=part["block_chars"]))
                           for part in item["parts"] if part["block"] == block]
            given = bool(stages)
            stages += [("omitted", dict(revision_id=item["revision_id"], reason=item["reason"]))
                       for item in call["omitted"] if item["chapter_id"] == chapter and block in numbers(item["blocks"])]
            if not stages and (call["omitted_unnamed"] or call["omission_record"] == "unknown"):
                stages.append(("unknown", dict(reason="the record does not name each omitted Block")))
            for stage, more in stages:
                add(stage, call, **base, **more)
            if given:
                if prior := [name for name in call["expands"] if name in holders]:
                    add("expansion", call, **base, expands=prior)
                sent = call["delivery"]
                events.append(dict(stage="delivery", position=sent["position"] if sent else None, **base,
                                   request=sent["request"] if sent else "none",
                                   request_attempt_id=sent["attempt_id"] if sent else None,
                                   form=sent["form"] if sent else None))
            if stages:
                holders.append(call["tool_call_id"])
        for item in record["drafts"]:
            if item["position"] == position and item["chapter_id"] == chapter and item["block"] == block:
                add("draft", item, tool_call_id=item["tool_call_id"], attempt_id=item["attempt_id"],
                    revision_id=item["base_revision_id"], proposal_id=item["proposal_id"])
    return dict(kind="block_path", project_id=record["project_id"], run_id=record["run_id"], chapter_id=chapter,
                block=block, citation=record["citations"]["manuscript"], events=events)


def block_lines(record):
    lines = ["block_path " + f"{record['project_id']}/{record['run_id']} " + fields(record, ("chapter_id", "block", "citation"))]
    for event in record["events"]:
        rest = [name for name in event if name != "stage"]
        lines.append(event["stage"] + " " + " ".join(
            f"{name}={','.join(event[name]) if isinstance(event[name], list) else '-' if event[name] is None else event[name]}"
            for name in rest))
    return "\n".join(lines)


def read_claims(path):
    with open(path, encoding="utf-8") as stream:
        claims = json.load(stream)["claims"]
    for claim in claims:
        # The output has the name of a claim, and no other text of the file.
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", claim["id"]) or not claim["source"]:
            raise ValueError()
        if not claim["agrees"] and not claim["contradicts"] or not all(claim["agrees"] + claim["contradicts"]):
            raise ValueError()
    return claims


def check_claims(record, claims, item):
    """Three separate facts of each claim: whether a request had its source, what the draft says, and whether the two
    agree. `item` reads one private item, and no text of it goes into the result."""
    draft = draft_text(record, item)
    return [check_claim(record, claim, draft, item) for claim in claims]


def draft_text(record, item):
    """The changed text of the Run, or the answer of a Run with no change."""
    calls = dict.fromkeys(draft["tool_call_id"] for draft in record["drafts"] if draft["tool_call_id"])
    if calls:
        texts = [change["candidate_text"] for name in calls
                 for change in json.loads(item("arguments", name) or "{}").get("changes", [])]
        return "\n".join(texts)
    if record["state"] != "completed" or not record["requests"]:
        return ""
    attempt, texts = record["requests"][-1]["attempt_id"], []
    for index in range(8):
        texts.append(item("output", attempt, index, "text") or "")
    return "\n".join(texts)


def check_claim(record, claim, draft, item):
    place = (claim["chapter_id"], claim["revision_id"])
    best = ("not_returned", None, "")
    for call in record["calls"]:
        whole = part = False
        for given in call["returned"]:
            if (given["chapter_id"], given["revision_id"]) == place:
                whole = whole or claim["block"] in numbers(given["blocks"])
                part = part or any(cut["block"] == claim["block"] for cut in given["parts"])
        if not whole and not part:
            continue
        sent = call["delivery"]
        if not sent or sent["request"] != "sent":
            state = "returned_not_delivered"
        else:
            state = "delivered" if whole else "part_delivered"
        order = ("not_returned", "returned_not_delivered", "part_delivered", "delivered")
        if order.index(state) > order.index(best[0]):
            best = (state, call["tool_call_id"], item("result", call["tool_call_id"]) or "")
    state, name, source = best
    if state == "not_returned":
        opened = [opening for opening in record["opening"]
                  if (opening["chapter_id"], opening["revision_id"]) == place and claim["block"] <= opening["blocks"]]
        sent = [request for request in record["requests"] if opened and request["position"] == opened[0]["position"]]
        if sent and sent[0]["request"] == "sent":
            # The request is JSON, so the words of the claim get the same escapes.
            state, source = "delivered_in_opening", item("request", sent[0]["attempt_id"]) or ""
            if json.dumps(claim["source"], ensure_ascii=False)[1:-1] in source:
                source = claim["source"]
    confirmed = claim["source"] in source
    agrees = any(words in draft for words in claim["agrees"])
    contradicts = any(words in draft for words in claim["contradicts"])
    says = {(True, True): "both", (True, False): "agrees", (False, True): "contradicts"}.get((agrees, contradicts), "silent")
    verdict = {"both": "unclear", "agrees": "correct", "contradicts": "incorrect", "silent": "not_stated"}[says]
    if not confirmed and says != "silent":
        verdict = "not_checked"
    return dict(id=claim["id"], delivery=state, tool_call_id=name, source="confirmed" if confirmed else "not_found",
                draft=says, claim=verdict)
