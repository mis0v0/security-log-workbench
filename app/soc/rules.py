"""Investigation questions and closure rules. Pure functions, no I/O.

A result ("찾지 못함") is always judged together with how it was observed, so
that "no alert" is never treated as "no activity". The rules check that the
needed confirmations exist; they do not prove that an incident is benign.
"""

from dataclasses import dataclass

MARGIN = 3600  # "before and after" reaches this far; project setting, not a standard

RESULTS = {
    "benign": "정상 근거 있음",
    "suspicious": "의심 근거 있음",
    "not_found": "찾지 못함",
    "not_applicable": "해당 없음",
    "unchecked": "확인하지 않음",
}
OBSERVATIONS = {
    "raw_checked": "원본 로그 확인",
    "alerts_only": "경보만 확인",
    "query_failed": "조회 실패",
    "not_collected": "수집되지 않음",
    "unknown": "관측 여부 모름",
}
DECISIONS = {
    "benign": "정상 확인",
    "false_positive": "오탐",
    "handoff": "이관",
    "compromise_suspected": "침해 의심",
    "insufficient": "정보 부족 종결",
    "reopen": "재조사",
}
STATE_AFTER = {
    "benign": "closed", "false_positive": "closed", "insufficient": "closed",
    "handoff": "handed_off", "compromise_suspected": "handed_off",
    "reopen": "investigating",
}


@dataclass(frozen=True)
class Question:
    id: str
    text: str
    required: bool
    may_skip: bool
    margin: int
    benign_hint: str
    suspicious_hint: str


QUESTIONS = (
    Question("Q1", "출발지는 무엇이며, 여러 사람이 함께 쓰는 주소인가?", True, True, 0,
             "출발지의 용도가 확인되고 이 활동과 맞음", "알 수 없는 출발지이거나 용도와 맞지 않음"),
    Question("Q2", "시도가 성공했다는 근거가 있는가?", True, True, 0,
             "차단·실패가 기록으로 확인됨", "성공하거나 실행된 흔적이 있음"),
    Question("Q3", "같은 서버에서 전후에 다른 활동이 있었는가?", True, False, MARGIN,
             "전후 활동이 예정된 작업으로 확인됨", "이 사건과 이어질 수 있는 활동이 있음"),
    Question("Q4", "실제 사용자나 프로세스를 특정했는가?", True, True, 0,
             "특정했고 정상 업무로 확인됨", "특정했고 정상 업무로 설명되지 않음"),
    Question("Q5", "대상이 이 공격에 취약했는가?", False, True, 0,
             "취약하지 않음이 확인됨", "취약한 상태로 확인됨"),
    Question("Q6", "다른 서버로 이어졌는가?", True, False, MARGIN,
             "다른 서버의 활동이 정상으로 확인됨", "다른 서버에 관련될 수 있는 활동이 있음"),
)
QUESTION_IDS = {q.id: q for q in QUESTIONS}


def answer_problems(answer, *, has_source_ip):
    """Contradictions that must not be saved."""
    question = QUESTION_IDS[answer["question"]]
    result, observation = answer["result"], answer["observation"]
    evidence = bool(answer["alerts"] or answer["assets"] or answer["source_ref"] or answer["raw_lines"])
    problems = []
    if result == "not_applicable":
        if not question.may_skip:
            problems.append("이 질문은 '해당 없음'으로 답할 수 없습니다.")
        if question.id == "Q1" and has_source_ip:
            problems.append("출발지 IP가 기록된 사건이므로 Q1은 '해당 없음'이 될 수 없습니다.")
        if not answer["note"]:
            problems.append("'해당 없음'에는 이유를 적어야 합니다.")
    if result in ("benign", "suspicious"):
        if not evidence:
            problems.append("정상·의심 판단에는 근거 경보, 자산 또는 원본 로그 위치가 필요합니다.")
        if not answer["note"]:
            problems.append("정상·의심 판단에는 이유를 적어야 합니다.")
        if observation not in ("raw_checked", "alerts_only"):
            problems.append("관측하지 못한 상태에서는 정상·의심으로 판단할 수 없습니다.")
    if result == "not_found" and observation in ("query_failed", "not_collected", "unknown"):
        problems.append("관측하지 못했다면 '찾지 못함'이 아니라 '확인하지 않음'입니다.")
    if observation == "raw_checked":
        if not answer["source_ref"]:
            problems.append("원본 로그를 확인했다면 어떤 로그인지 적어야 합니다.")
        if answer["checked_from"] is None or answer["checked_to"] is None:
            problems.append("원본 로그를 확인한 시간 범위를 적어야 합니다.")
        elif answer["checked_from"] > answer["checked_to"]:
            problems.append("확인한 시간 범위의 시작이 끝보다 늦습니다.")
    return problems


def open_item(question, answer, *, begin, end, alert_ids, regrouped=None, unlooked=()):
    """Why this question does not yet support a benign closure, or None.

    regrouped is the incident revision at the last link or unlink (-1 when only records
    from before revisions were kept exist). An answer written at or before it, or with no
    revision of its own, was about a different set of servers, sources and times.

    The same trust levels hold for every result: a raw check counts only when this system
    made the lookup, and Q3 and Q6 (margin > 0) are met only by such a raw check.
    """
    if answer is None or answer["result"] == "unchecked":
        why = OBSERVATIONS[answer["observation"]] if answer else "답이 없음"
        return f"확인하지 않음 ({why})"
    if answer["result"] == "suspicious":
        return "의심 근거가 있음"
    if not set(answer["alerts"]) <= alert_ids:
        return "근거 경보가 더 이상 이 사건에 없음. 다시 답해야 함"
    if regrouped is not None and (answer["revision"] is None or answer["revision"] <= regrouped):
        return "답한 뒤 함께 조사하는 사건이 바뀜. 다시 답해야 함"
    result = RESULTS[answer["result"]]
    if answer["observation"] == "raw_checked" and not answer["lookups"]:
        # The span was typed by the analyst, so the system cannot check that it covers the incident.
        return f"{result} (분석가의 원본 확인 기록). 시스템 조회 기록이 없어 정상 확인의 근거가 되지 않음"
    if question.margin and answer["observation"] != "raw_checked":
        return (f"{result} ({OBSERVATIONS[answer['observation']]}). 이 질문은 앞뒤 {question.margin // 60}분의 "
                "원본 로그를 이 시스템으로 조회해야 함")
    if unlooked:
        return "같은 시간대를 조회하지 않은 서버가 있음: " + ", ".join(unlooked) + f" (앞뒤 {question.margin // 60}분 포함)"
    if answer["observation"] == "raw_checked" and not (
            answer["checked_from"] <= begin - question.margin
            and answer["checked_to"] >= end + question.margin):
        return "확인한 원본 로그의 시간 범위가 사건 전체를 덮지 않음" + (
            f" (앞뒤 {question.margin // 60}분 포함)" if question.margin else "")
    if answer["result"] == "not_found" and answer["observation"] != "raw_checked":
        return "찾지 못함 (경보만 확인). 경보가 없다고 활동이 없는 것은 아님"
    return None


def evaluate(answers, *, begin, end, alert_ids, nearby=(), regrouped=None, unlooked=None):
    """Return open items and, per decision, the reasons that block it."""
    suspicious = [q for q, a in answers.items() if a["result"] == "suspicious"]
    open_items = []
    for question in QUESTIONS:
        why = open_item(question, answers.get(question.id),
                        begin=begin, end=end, alert_ids=alert_ids, regrouped=regrouped,
                        unlooked=(unlooked or {}).get(question.id, ()))
        if why:
            open_items.append({"question": question.id, "text": question.text,
                               "required": question.required, "why": why,
                               "suspicious": question.id in suspicious})
    supported = [q for q, a in answers.items() if a["result"] == "benign"]
    benign = [f"{i['question']}: {i['why']}" for i in open_items
              if i["required"] or i["question"] in suspicious]
    if not supported:
        benign.append("정상이라는 근거가 하나도 없음")
    if nearby:
        benign.append(f"앞뒤 {MARGIN // 60}분 안의 연결 후보를 검토하지 않음: "
                      + ", ".join(f"#{n}" for n in nearby))
    return {
        "open_items": open_items,
        "blocked": {
            "benign": benign,
            "false_positive": list(benign),
            "handoff": [],
            "compromise_suspected": [] if suspicious else ["의심 근거로 답한 질문이 없음"],
            "insufficient": ([f"{', '.join(sorted(suspicious))}에 의심 근거가 있음. "
                              "이관하거나 침해 의심으로 판단해야 함"] if suspicious else []),
        },
    }
