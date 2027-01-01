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


def shown(value):
    if value is None or value == []:
        return "-"
    if isinstance(value, bool):
        return str(value).lower()
    return ",".join(map(str, value)) if isinstance(value, list) else value


def fields(item, names):
    return " ".join(f"{name}={shown(item[name])}" for name in names)


GIVEN = ("new", "overlap_in_batch", "repeat_of_opening", "repeat_of_earlier_call", "repeat_of_earlier_run", "reread")


def delivery(call):
    sent = call["delivery"]
    if sent is None:
        return "delivery=none"
    return (f"delivery={sent['request']} request_position={sent['position']} request_attempt_id={shown(sent['attempt_id'])} "
            + fields(sent, ("form", "kept_result_tokens", "later_requests")))


def evidence(record):
    """Each count of text is a count of characters that the Host made, and it is no count of billed tokens."""
    scope, first, cost = record["scope"], record["first_paragraph"], record["cost"]
    lines = [f"manuscript_evidence {record['project_id']}/{record['run_id']} {record['run_kind']} {record['state']} "
             f"model_turns={record['model_turns']} continued_runs={record['continued_runs']}",
             "scope " + fields(scope, ("current_chapter_id", "current_revision_id"))]
    lines += [f"readable {item['position']} manuscript={item['manuscript']} "
              f"insertion_point={json.dumps(item['insertion_point'], separators=(',', ':')) if item['insertion_point'] else '-'}"
              for item in scope["writing"]]
    lines += ["request " + fields(item, ("position", "attempt_id", "request", "text_items")) for item in record["requests"]]
    lines += ["opening " + fields(item, ("position", "chapter_id", "revision_id", "blocks", "chars"))
              for item in record["opening"]]
    for call in record["calls"]:
        name = call["tool_call_id"]
        lines.append(f"call {call['position']}/{call['call_position']} {name} "
                     + fields(call, ("attempt_id", "operation", "state", "refusal", "omission_record"))
                     + " " + delivery(call))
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
        lines += [f"expands {name} earlier_call={item['tool_call_id']} " + fields(item, ("chapter_id", "revision_id", "blocks"))
                  for item in call["expands"]]
        lines.append(f"given_chars {name} " + fields(call["given"], GIVEN))
    lines += [f"batch_chars {item['position']} " + fields(item, ("attempt_id", "calls")) + " " + fields(item["given"], GIVEN)
              for item in record["batches"]]
    lines += [f"missing_revision {revision}" for revision in record["missing_revisions"]]
    lines += ["draft " + fields(item, ("position", "attempt_id", "tool_call_id", "proposal_id", "chapter_id",
                                       "base_revision_id", "block")) for item in record["drafts"]]
    cited = record["citations"]
    lines.append(f"citation manuscript={cited['manuscript']}")
    lines += ["citation memory " + fields(item, ("position", "memory_entry_id", "version", "source", "sentence_found"))
              for item in cited["memory"]]
    lines += ["citation research " + fields(item, ("position", "research_artifact_id", "claim", "kind", "source_id"))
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


# The order of the events of one position: its request, then its response.
REQUEST, RESPONSE, DRAFT, NO_DELIVERY = range(4)


def block_path(record, chapter, block):
    """What happened to the Block number `block` of `chapter`, in the order of the Run. A change of the Chapter can
    give the number to another Block, so each event names its Revision."""
    events = []

    def add(stage, position, order, **more):
        events.append(((position, *order), dict(stage=stage, position=position, **more)))

    def has(item):
        return item["chapter_id"] == chapter and block in numbers(item["blocks"])

    for item in record["opening"]:
        if item["chapter_id"] == chapter and block <= item["blocks"]:
            add("opening", item["position"], (REQUEST,), revision_id=item["revision_id"])
    for index, call in enumerate(record["calls"]):
        base, stages = dict(tool_call_id=call["tool_call_id"], attempt_id=call["attempt_id"]), []
        for item in call["returned"]:
            if has(item):
                stages.append(("returned", dict(revision_id=item["revision_id"])))
            stages += [("cut", dict(revision_id=item["revision_id"], first_char=part["first_char"],
                                    chars=part["chars"], block_chars=part["block_chars"]))
                       for part in item["parts"] if item["chapter_id"] == chapter and part["block"] == block]
        sent = call["delivery"] if stages else None
        if stages and not sent:
            events.append(((call["position"], NO_DELIVERY, index), dict(
                stage="delivery", position=None, **base, request="none", request_attempt_id=None, form=None)))
        if sent:
            add("delivery", sent["position"], (REQUEST, index), **base, request=sent["request"],
                request_attempt_id=sent["attempt_id"], form=sent["form"])
        if expands := [item["tool_call_id"] for item in call["expands"] if has(item)]:
            stages.append(("expansion", dict(expands=expands)))
        stages += [("omitted", dict(revision_id=item["revision_id"], reason=item["reason"]))
                   for item in call["omitted"] if has(item)]
        if not stages and (call["omitted_unnamed"] or call["omission_record"] == "unknown"):
            stages.append(("unknown", dict(reason="the record does not name each omitted Block")))
        for stage, more in stages:
            add(stage, call["position"], (RESPONSE, index), **base, **more)
    for item in record["drafts"]:
        if item["chapter_id"] == chapter and item["block"] == block:
            add("draft", item["position"], (DRAFT,), tool_call_id=item["tool_call_id"], attempt_id=item["attempt_id"],
                revision_id=item["base_revision_id"], proposal_id=item["proposal_id"])
    return dict(kind="block_path", project_id=record["project_id"], run_id=record["run_id"], chapter_id=chapter,
                block=block, citation=record["citations"]["manuscript"],
                events=[event for _, event in sorted(events, key=lambda event: event[0])])


def block_lines(record):
    lines = ["block_path " + f"{record['project_id']}/{record['run_id']} " + fields(record, ("chapter_id", "block", "citation"))]
    for event in record["events"]:
        rest = [name for name in event if name != "stage"]
        lines.append(event["stage"] + " " + fields(event, rest))
    return "\n".join(lines)


def read_claims(path):
    with open(path, encoding="utf-8") as stream:
        claims = json.load(stream)["claims"]
    for claim in claims:
        # The output has the name of a claim, and no other text of the file.
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", claim["id"]) or not claim["source"]:
            raise ValueError()
        if type(claim["block"]) is not int or claim["block"] < 1:
            raise ValueError()
        if not claim["agrees"] and not claim["contradicts"] or not all(claim["agrees"] + claim["contradicts"]):
            raise ValueError()
    return claims


def check_claims(record, claims, item):
    """Three separate facts of each claim: whether a request had its source, what the draft says, and whether the two
    agree. `item` reads one private item, or gives `None`, and no text of it goes into the result."""
    texts = draft_texts(record, item)
    return [check_claim(record, claim, texts, item) for claim in claims]


def draft_texts(record, item):
    """Each text that the Author got, with the position of its response: the changes that opened, or the answer of a
    Run with no such change. `None` when the command cannot read one of them or the Run has none."""
    opened = {}
    for draft in record["drafts"]:
        if draft["proposal_id"]:
            opened.setdefault((draft["position"], draft["tool_call_id"]), set()).add(draft["block_id"])
    texts = []
    for (position, name), blocks in opened.items():
        arguments = item("arguments", name) if name else None
        if arguments is None:
            return None
        texts += [(position, change["candidate_text"]) for change in json.loads(arguments)["changes"]
                  if change["block_id"] in blocks]
    if not opened and record["state"] == "completed" and record["requests"]:
        answer = record["requests"][-1]
        parts = [item("output", answer["attempt_id"], index, "text") for index in answer["text_items"]]
        if parts and None not in parts:
            texts.append((answer["position"], "\n\n".join(parts)))
    return texts or None


def statement(claim, texts):
    """What the texts say of the claim, and the position of the first text that says it."""
    if texts is None:
        return "unavailable", None
    said = {kind: [position for position, text in texts if any(words in text for words in claim[kind])]
            for kind in ("agrees", "contradicts")}
    positions = said["agrees"] + said["contradicts"]
    if not positions:
        return "silent", max(position for position, _ in texts)
    return "both" if said["agrees"] and said["contradicts"] else "agrees" if said["agrees"] else "contradicts", min(positions)


DELIVERIES = ("not_returned", "returned_not_delivered", "delivered_after_draft", "part_delivered", "delivered_in_opening",
              "delivered")


def deliveries(record, claim, written):
    """Each time that the Run got the Block of the claim: the state, the ToolCall, and the first and the last character.
    A delivery counts only when its request is not after the response `written`."""
    def state(sent, kind):
        if not sent or sent["request"] != "sent":
            return "returned_not_delivered"
        return kind if written is None or sent["position"] <= written else "delivered_after_draft"

    def same(item):
        return (item["chapter_id"], item["revision_id"]) == (claim["chapter_id"], claim["revision_id"])

    requests = {request["position"]: request for request in record["requests"]}
    found = [(state(requests.get(item["position"]), "delivered_in_opening"), None, 0, None)
             for item in record["opening"] if same(item) and claim["block"] <= item["blocks"]]
    for call in record["calls"]:
        for item in filter(same, call["returned"]):
            if claim["block"] in numbers(item["blocks"]):
                found.append((state(call["delivery"], "delivered"), call["tool_call_id"], 0, None))
            found += [(state(call["delivery"], "part_delivered"), call["tool_call_id"], part["first_char"],
                       part["first_char"] + part["chars"])
                      for part in item["parts"] if part["block"] == claim["block"]]
    return found


def check_claim(record, claim, texts, item):
    says, written = statement(claim, texts)
    found = deliveries(record, claim, written)
    delivered = any(DELIVERIES.index(state) >= DELIVERIES.index("part_delivered") for state, *_ in found)
    text = item("block", claim["revision_id"], claim["block"], "text") if delivered else None

    def rank(delivery):
        state, _, first, last = delivery
        return DELIVERIES.index(state), text is not None and claim["source"] in text[first:last]

    best = max(found, key=rank, default=("not_returned", None, 0, 0))
    source = ("not_delivered" if not delivered else "unavailable" if text is None
              else "confirmed" if rank(best)[1] else "not_found")
    verdict = {"both": "unclear", "agrees": "correct", "contradicts": "incorrect", "silent": "not_stated"}.get(says)
    return dict(id=claim["id"], delivery=best[0], tool_call_id=best[1], source=source, draft=says,
                claim=verdict if verdict and source == "confirmed" else "not_checked")
