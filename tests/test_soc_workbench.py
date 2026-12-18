"""Controlled cases: copies, grouping, links, closure rules, raw lookups, relations, storage, web boundary."""

import ast
import hashlib
import json
from pathlib import Path
import sqlite3

from fastapi.testclient import TestClient
import pytest

from app.soc import insight, load, rawlog, rules, store
from app.soc.web import create_app

ROOT = Path(__file__).resolve().parents[1]
WEB, MAIL, VPN = "10.0.0.2", "10.0.0.3", "10.0.0.9"
LOCAL = {"base_url": "http://127.0.0.1:8010", "client": ("127.0.0.1", 50000)}


def alert(second, server=WEB, location="/var/log/auth.log", log=None, rule="100", level=5, text="Synthetic", **data):
    when = f"2030-01-01T{second // 3600:02}:{second // 60 % 60:02}:{second % 60:02}.000000Z"
    item = {"agent": {"ip": server}, "rule": {"id": rule, "level": level, "description": text},
            "data": data, "@timestamp": when, "location": location}
    if log is not None:
        item["full_log"] = log
    return item


@pytest.fixture
def workbench(tmp_path):
    def build(*alerts):
        source, db = tmp_path / "alerts.json", tmp_path / "data" / "soc.db"
        source.write_text("\n".join(json.dumps(a) for a in alerts) + "\n", "utf-8")
        assets = tmp_path / "assets.json"
        assets.write_text(json.dumps({"basis": "synthetic", "assets": [
            {"ip": WEB, "name": "web", "role": "웹 서버", "shared": False},
            {"ip": VPN, "name": "vpn", "role": "VPN 서버", "shared": True}]}), "utf-8")
        summary = load.load_alerts(source, db, load.Dataset("synthetic", "test", "none", assets))
        return summary, db, TestClient(create_app(db), **LOCAL)
    return build


def send(client, number, path, **body):
    revision = client.get(f"/api/soc/incidents/{number}").json()["incident"]["revision"]
    return client.post(f"/api/soc/incidents/{number}/{path}", json={"revision": revision, **body})


RAW = {"observation": "raw_checked", "source_ref": "web:/var/log/auth.log 전체"}


def answer(client, number, question, result, observation="alerts_only", **body):
    if observation == "raw_checked":
        detail = client.get(f"/api/soc/incidents/{number}").json()
        body = {**RAW, "checked_from": detail["begin"] - rules.MARGIN,
                "checked_to": detail["end"] + rules.MARGIN, **body}
    return send(client, number, "answers", question=question, result=result,
                **{"observation": observation, "note": "확인함", **body})


# A raw log around 2030-01-01 that reaches well past both sides of the test incidents.
WIDE = "2029-12-31 22:00:00 web start\n2030-01-01 06:00:00 web end\n"


@pytest.fixture
def closable(workbench, tmp_path):
    """A workbench whose raw index lets the system itself check the hour around an incident."""
    def build(*alerts):
        summary, db, client = workbench(*alerts)
        folder = tmp_path / "wide" / "gather" / "web" / "logs"
        folder.mkdir(parents=True)
        (folder / "auth.log").write_text(WIDE, "utf-8")
        rawlog.build(tmp_path / "wide", db.with_name("raw.db"), {
            "dataset": "synthetic", "license": "none", "origin": "test", "year": 2030,
            "hosts": {"web": {"ip": WEB, "logs": ["auth.log"]}},
            "files": {"gather/web/logs/auth.log": hashlib.sha256(WIDE.encode()).hexdigest()}})
        return summary, db, client
    return build


def checked(client, number, before=rules.MARGIN, after=rules.MARGIN):
    detail = client.get(f"/api/soc/incidents/{number}").json()
    found = client.post("/api/soc/raw/lookup", json={"incident": number, "server": WEB, "log": "auth.log",
                                                     "begin": detail["begin"] - before, "end": detail["end"] + after}).json()
    assert found["status"] in ("found", "none")
    return found["id"]


def fill_benign(client, number, evidence):
    assert answer(client, number, "Q1", "benign", assets=[WEB], alerts=[evidence]).status_code == 200
    look = checked(client, number)
    for question in ("Q2", "Q3", "Q6"):
        assert answer(client, number, question, "not_found", "raw_checked", lookups=[look]).status_code == 200
    assert answer(client, number, "Q4", "benign", alerts=[evidence]).status_code == 200


# --- loading ---------------------------------------------------------------

def test_copies_are_marked_but_kept_and_same_file_repeats_stay_events(workbench):
    eve = {"src_ip": VPN, "dest_ip": WEB, "alert": {"signature_id": "7"}}
    fast = {"srcip": VPN, "dstip": f"{WEB}:80", "id": "1:7:2"}
    summary, db, client = workbench(
        alert(1, location="/var/log/a.log", log="same"), alert(1, location="/var/log/a.log", log="same"),
        alert(1, location="/var/log/b.log", log="same"),
        alert(2, location="/s/fast.log", log="x", level=10, **fast), alert(2, location="/s/eve.json", **eve),
        alert(2, location="/s/fast.log", log="other target", **{**fast, "dstip": f"{MAIL}:80"}))
    assert (summary["raw"], summary["copies"], summary["analyzed"]) == (6, 2, 4)
    with store.opened(db) as connection:
        rows = connection.execute("SELECT line_no, copy_of FROM alert WHERE copy_of IS NOT NULL ORDER BY 1").fetchall()
        assert [tuple(r) for r in rows] == [(3, 1), (4, 5)]
        assert connection.execute("SELECT max_level, copy_max_level FROM incident").fetchone()[:] == (5, 10)
    assert client.get("/api/soc/alerts/5").json()["copies"][0]["line_no"] == 4


def test_alert_list_keeps_detections_that_share_a_rule_number_apart(workbench):
    _, _, client = workbench(alert(1, rule="86601", text="first"), alert(2, rule="86601", text="second"))
    for activity in client.get("/api/soc/incidents/1").json()["activities"]:
        listed = client.get("/api/soc/incidents/1/alerts", params={"rule": activity["rule_id"], "text": activity["rule_text"]})
        assert [a["rule_text"] for a in listed.json()["items"]] == [activity["rule_text"]]


@pytest.mark.parametrize("bad", ['{"broken"', '[]', '{"rule": {}}', '{"a": NaN}'])
def test_malformed_lines_stop_the_load_and_are_located(tmp_path, bad):
    source, db = tmp_path / "a.json", tmp_path / "soc.db"
    source.write_text(json.dumps(alert(1)) + "\n" + bad + "\n", "utf-8")
    with pytest.raises(load.LoadError, match="1개.*2"):
        load.load_alerts(source, db, load.Dataset("s", "t", "n"))
    assert not db.exists()


def test_command_line_accepts_only_the_approved_public_file(tmp_path, capsys):
    source, db = tmp_path / "a.json", tmp_path / "soc.db"
    source.write_text(json.dumps(alert(1)), "utf-8")
    assert load.main([str(source), "--db", str(db)]) == 1
    assert "INSTALL_HOLD" in capsys.readouterr().err and not db.exists()


def test_loading_never_replaces_an_existing_investigation(workbench):
    _, db, _ = workbench(alert(1))
    before = db.read_bytes()
    with pytest.raises(store.StoreError, match="덮어쓰지"):
        workbench(alert(2))
    assert db.read_bytes() == before and db.stat().st_mode & 0o777 == 0o600


def test_source_and_history_rows_cannot_be_changed(workbench):
    _, db, client = workbench(alert(1))
    answer(client, 1, "Q2", "not_found")
    send(client, 1, "decisions", kind="handoff", reason="r", next_steps="n")
    connection = sqlite3.connect(db)
    for table in ("alert", "answer", "decision", "source_file"):
        for statement in (f"DELETE FROM {table}", f"UPDATE {table} SET id = id + 100"):
            with pytest.raises(sqlite3.IntegrityError, match="append-only"):
                connection.execute(statement)
    connection.close()


# --- grouping and links -----------------------------------------------------

def test_unrelated_records_are_not_grouped_offered_or_linkable(workbench):
    _, _, client = workbench(alert(0, srcip="192.0.2.1"), alert(1800), alert(3601), alert(5, server=MAIL, srcip="192.0.2.2"))
    queue = client.get("/api/soc/incidents?sort=time").json()
    assert [(i["server"], i["alerts"]) for i in queue["items"]] == [(WEB, 2), (MAIL, 1), (WEB, 1)]
    detail = client.get("/api/soc/incidents/1").json()
    assert [c["server"] for c in detail["candidates"]] == [WEB] and detail["elsewhere"] == []
    refused = send(client, 1, "links", other=queue["items"][1]["id"], verdict="linked")
    assert refused.status_code == 422 and "시간이 가깝다" in refused.json()["message"]


def test_link_is_confirmed_by_the_analyst_and_can_be_undone(workbench):
    _, _, client = workbench(alert(0, srcip=VPN), alert(4000), alert(10, server=MAIL, srcip=VPN))
    detail = client.get("/api/soc/incidents/1").json()
    assert len(detail["members"]) == 1 and detail["elsewhere"][0]["server"] == MAIL
    later, mail = detail["candidates"][0]["id"], detail["elsewhere"][0]["incident"]
    for other in (later, mail):
        assert send(client, 1, "links", other=other, verdict="linked").status_code == 200
    assert client.get("/api/soc/incidents").json()["total"] == 1
    assert client.get(f"/api/soc/incidents/{later}").json() == {"moved_to": 1}
    assert answer(client, 1, "Q3", "benign", alerts=[2]).status_code == 200
    detail = send(client, 1, "links", other=later, verdict="undone").json()
    assert len(detail["members"]) == 2
    assert any("더 이상 이 사건에 없음" in i["why"] for i in detail["evaluation"]["open_items"])
    assert send(client, 1, "links", other=later, verdict="unrelated").status_code == 422
    detail = send(client, 1, "links", other=later, verdict="unrelated", note="예정된 작업").json()
    assert detail["candidates"][0]["unrelated"] == "예정된 작업" and len(detail["links"]) == 4


# --- closure ----------------------------------------------------------------

def test_benign_closure_is_possible_when_everything_is_confirmed(closable):
    _, _, client = closable(alert(0, srcip=WEB, log="backup"), alert(60))
    assert send(client, 1, "decisions", kind="benign", reason="r").json()["code"] == "BLOCKED"
    fill_benign(client, 1, 1)
    closed = send(client, 1, "decisions", kind="benign", reason="예정된 백업으로 확인")
    assert closed.status_code == 200 and closed.json()["incident"]["state"] == "closed"
    assert answer(client, 1, "Q2", "not_found").status_code == 422  # a closed incident must be reopened
    assert send(client, 1, "decisions", kind="reopen", reason="새 정보").json()["incident"]["state"] == "investigating"


@pytest.mark.parametrize(("question", "result", "change"), [
    ("Q2", "not_found", {"observation": "alerts_only"}),
    ("Q2", "unchecked", {"observation": "query_failed"}),
    ("Q2", "unchecked", {"observation": "not_collected"}),
    ("Q4", "unchecked", {"observation": "unknown"}),
    ("Q5", "suspicious", {"observation": "alerts_only", "alerts": [1]}),
    ("Q3", "not_found", {"observation": "raw_checked", "checked_from": 1893456030.0}),
])
def test_one_weak_answer_blocks_benign_closure(closable, question, result, change):
    _, _, client = closable(alert(0), alert(60))
    fill_benign(client, 1, 1)
    assert answer(client, 1, question, result, **change).status_code == 200
    blocked = send(client, 1, "decisions", kind="benign", reason="r")
    assert blocked.status_code == 422 and blocked.json()["reasons"][0].startswith(question)


def test_a_raw_check_the_analyst_only_typed_is_kept_but_cannot_close_as_benign(closable):
    _, _, client = closable(alert(0, srcip=WEB), alert(60))
    fill_benign(client, 1, 1)
    detail = client.get("/api/soc/incidents/1").json()
    # Covers the whole hour on paper, and is saved and shown as the analyst's statement.
    assert answer(client, 1, "Q3", "not_found", "raw_checked", checked_from=0, checked_to=9e10).status_code == 200
    for kind in ("benign", "false_positive"):
        reasons = send(client, 1, "decisions", kind=kind, reason="r").json()["reasons"]
        assert reasons == ["Q3: 찾지 못함 (분석가의 원본 확인 기록). 시스템 조회 기록이 없어 정상 확인의 근거가 되지 않음"]
    assert "시스템이 확인하지 않음" in client.get("/soc/incidents/1/report").text
    assert send(client, 1, "decisions", kind="insufficient", reason="원문을 이 컴퓨터에서 볼 수 없음").status_code == 200
    assert detail["answers"]["Q3"]["lookups"]


def test_an_answer_made_before_unlinking_is_asked_again(closable):
    _, _, client = closable(alert(0, srcip=VPN), alert(10, server=MAIL, srcip=VPN))
    mail = client.get("/api/soc/incidents/1").json()["elsewhere"][0]["incident"]
    assert send(client, 1, "links", other=mail, verdict="linked").status_code == 200
    fill_benign(client, 1, 1)
    reasons = send(client, 1, "decisions", kind="benign", reason="r").json()["reasons"]
    assert reasons == [f"Q3: 같은 시간대를 조회하지 않은 서버가 있음: {MAIL} (앞뒤 60분 포함)"]  # only web was looked up
    detail = send(client, 1, "links", other=mail, verdict="undone").json()
    assert {i["question"] for i in detail["evaluation"]["open_items"] if "사건이 바뀜" in i["why"]} == {"Q1", "Q2", "Q3", "Q4", "Q6"}
    fill_benign(client, 1, 1)
    assert send(client, 1, "decisions", kind="benign", reason="다시 확인함").status_code == 200


def test_linking_after_the_raw_check_reopens_the_question(closable):
    _, _, client = closable(alert(0), alert(4000))
    fill_benign(client, 1, 1)
    detail = send(client, 1, "links", other=2, verdict="linked").json()
    blocked = detail["evaluation"]["blocked"]["benign"]
    assert [r[:2] for r in blocked] == ["Q1", "Q2", "Q3", "Q4", "Q6"] and all("사건이 바뀜" in r for r in blocked)


def blockers(client, number, kind="benign"):
    found = send(client, number, "decisions", kind=kind, reason="r", next_steps="원문 확인")
    return found.status_code, found.json().get("reasons", [])


@pytest.mark.parametrize(("question", "result", "observation"), [
    ("Q1", "benign", "raw_checked"), ("Q2", "benign", "raw_checked"), ("Q4", "not_applicable", "raw_checked"),
    ("Q3", "benign", "raw_checked"), ("Q6", "benign", "raw_checked"),       # typed: the analyst's statement
    ("Q3", "benign", "alerts_only"), ("Q6", "benign", "alerts_only"),       # alerts cannot stand in for raw logs
    ("Q3", "not_found", "alerts_only"), ("Q6", "not_found", "alerts_only"),
])
def test_every_result_needs_the_same_trust_to_close_as_benign(closable, question, result, observation):
    _, _, client = closable(alert(0, srcip=WEB), alert(60))
    fill_benign(client, 1, 1)
    assert answer(client, 1, question, result, observation, alerts=[1]).status_code == 200  # kept as recorded
    for kind in ("benign", "false_positive"):
        code, reasons = blockers(client, 1, kind)
        assert code == 422 and len(reasons) == 1 and reasons[0].startswith(question)
        assert ("분석가의 원본 확인 기록" if observation == "raw_checked" else "이 시스템으로 조회해야 함") in reasons[0]
    assert blockers(client, 1, "handoff")[0] == 200  # handoff, insufficient and suspicion stay open


@pytest.mark.parametrize("question", ["Q3", "Q6"])
def test_a_benign_raw_answer_backed_by_a_system_lookup_still_closes(closable, question):
    _, _, client = closable(alert(0, srcip=WEB), alert(60))
    fill_benign(client, 1, 1)
    assert answer(client, 1, question, "benign", "raw_checked", lookups=[checked(client, 1)]).status_code == 200
    assert blockers(client, 1)[0] == 200


def test_regrouping_is_ordered_by_revision_not_by_the_clock(closable, monkeypatch):
    _, db, client = closable(alert(0, srcip=VPN), alert(10, server=MAIL, srcip=VPN))
    mail = client.get("/api/soc/incidents/1").json()["elsewhere"][0]["incident"]
    fill_benign(client, 1, 1)
    first = min(r[0] for r in sqlite3.connect(db).execute("SELECT at FROM answer"))
    monkeypatch.setattr(store.time, "time", lambda: first - 600)  # the clock stepped back
    for verdict in ("linked", "undone"):
        assert send(client, 1, "links", other=mail, verdict=verdict).status_code == 200
    monkeypatch.undo()
    for again in (client, TestClient(create_app(db), **LOCAL)):  # and after a restart
        code, reasons = blockers(again, 1)
        assert code == 422 and [r[:2] for r in reasons] == ["Q1", "Q2", "Q3", "Q4", "Q6"]
        assert all("사건이 바뀜" in r for r in reasons)
    monkeypatch.setattr(store.time, "time", lambda: first - 1200)  # answering again counts, whatever the clock says
    fill_benign(client, 1, 1)
    monkeypatch.undo()
    assert blockers(client, 1)[0] == 200


@pytest.mark.parametrize(("second", "ok"), [(0, True), (0.5, False), (1, False)])
def test_two_lookups_join_only_where_they_touch(closable, second, ok):
    _, _, client = closable(alert(0, srcip=WEB), alert(60))
    fill_benign(client, 1, 1)
    detail = client.get("/api/soc/incidents/1").json()
    begin, end, middle = detail["begin"] - rules.MARGIN, detail["end"] + rules.MARGIN, detail["begin"]
    ids = [lookup(client, b, e)["id"] for b, e in ((begin, middle), (middle + second, end))]
    for question in ("Q3", "Q6"):
        assert answer(client, 1, question, "not_found", "raw_checked", lookups=ids).status_code == 200
    code, reasons = blockers(client, 1)
    assert (code == 200) is ok, reasons
    if not ok:  # a hole of a second or less is still time nobody looked at
        assert [r[:2] for r in reasons] == ["Q3", "Q6"]


def test_a_closed_report_keeps_the_decision_apart_from_todays_rules(closable):
    _, _, client = closable(alert(0, srcip=WEB), alert(60))
    fill_benign(client, 1, 1)
    send(client, 1, "decisions", kind="handoff", reason="야간 담당에게", next_steps="원문 확인")
    report = client.get("/soc/incidents/1/report").text
    assert "판단 당시 확인하지 못한 사항" in report and "현재 기준으로 확인하지 못한 사항" in report
    assert "다시 내릴 수 없습니다" not in report  # handoff is not blocked by today's rules


def test_insufficient_information_is_its_own_outcome_and_cannot_hide_suspicion(workbench):
    _, _, client = workbench(alert(0))
    answer(client, 1, "Q2", "unchecked", "not_collected")
    answer(client, 1, "Q3", "suspicious", alerts=[1])
    assert send(client, 1, "decisions", kind="insufficient", reason="로그 없음").json()["code"] == "BLOCKED"
    answer(client, 1, "Q3", "unchecked", "query_failed")
    assert send(client, 1, "decisions", kind="compromise_suspected", reason="r", next_steps="n").json()["code"] == "BLOCKED"
    closed = send(client, 1, "decisions", kind="insufficient", reason="로그 없음").json()
    assert closed["decisions"][-1]["kind"] == "insufficient"
    report = client.get("/soc/incidents/1/report").text
    assert "정보 부족 종결" in report and "수집되지 않음" in report and "조회 실패" in report


@pytest.mark.parametrize("body", [
    {"result": "benign", "observation": "alerts_only"},
    {"result": "suspicious", "observation": "not_collected", "alerts": [1]},
    {"result": "not_found", "observation": "query_failed"},
    {"result": "not_found", "observation": "raw_checked", "source_ref": ""},
    {"result": "not_applicable", "observation": "alerts_only", "question": "Q3"},
    {"result": "not_applicable", "observation": "alerts_only", "question": "Q1"},
    {"result": "benign", "observation": "alerts_only", "alerts": [2]},
    {"result": "benign", "observation": "alerts_only", "assets": [MAIL]},
])
def test_contradictory_or_foreign_evidence_is_not_saved(workbench, body):
    _, _, client = workbench(alert(0, srcip=VPN), alert(0, server=MAIL))
    assert send(client, 1, "answers", **{"question": "Q2", "note": "n", **body}).status_code == 422
    assert client.get("/api/soc/incidents/1").json()["answers"] == {}


def test_stale_edit_is_refused(workbench):
    _, _, client = workbench(alert(0))
    answer(client, 1, "Q2", "not_found")
    stale = client.post("/api/soc/incidents/1/decisions",
                        json={"revision": 0, "kind": "handoff", "reason": "r", "next_steps": "n"})
    assert stale.status_code == 409 and client.get("/api/soc/incidents/1").json()["decisions"] == []


def test_benign_closure_waits_for_nearby_candidates_and_the_time_around_the_incident(closable):
    _, _, client = closable(alert(0, srcip=WEB), alert(3000), alert(3001))
    fill_benign(client, 1, 1)
    short = checked(client, 1, after=0)
    assert answer(client, 1, "Q6", "not_found", "raw_checked", lookups=[short]).status_code == 200
    reasons = send(client, 1, "decisions", kind="benign", reason="r").json()["reasons"]
    assert reasons[0].startswith("Q6") and "앞뒤 60분" in reasons[0] and "#2" in reasons[1]
    fill_benign(client, 1, 1)
    assert send(client, 1, "links", other=2, verdict="unrelated", note="정기 작업").status_code == 200
    assert send(client, 1, "decisions", kind="benign", reason="r").status_code == 200


# --- raw logs ---------------------------------------------------------------

DAY = 1893456000  # 2030-01-01 00:00 UTC
QUIET, NOISY = "Jan  1 00:30:00 web cron[1]: quiet <img src=x>", "Jan  1 01:00:00 web su[2]: noisy"
LOG = "\n".join(["Jan  1 00:00:00 web boot", QUIET, NOISY, "Jan  1 03:00:00 web end"]) + "\n"


@pytest.fixture
def raw(tmp_path):
    folder = tmp_path / "raw" / "gather" / "web" / "logs"
    folder.mkdir(parents=True)
    (folder / "auth.log").write_text(LOG, "utf-8")
    approved = {"dataset": "synthetic", "license": "none", "origin": "test", "year": 2030,
                "hosts": {"web": {"ip": WEB, "logs": ["auth.log", "mail.log"]}},
                "files": {"gather/web/logs/auth.log": hashlib.sha256(LOG.encode()).hexdigest()}}

    def build(db):
        rawlog.build(tmp_path / "raw", db.with_name("raw.db"), approved)
        return approved
    return build


def lookup(client, begin=DAY, end=DAY + 3 * 3600, server=WEB, log="auth.log", incident=1, **more):
    return client.post("/api/soc/raw/lookup", json={"incident": incident, "server": server, "log": log,
                                                    "begin": begin, "end": end, **more}).json()


def test_every_lookup_outcome_is_distinct_and_recorded(workbench, raw):
    _, db, client = workbench(alert(3600, log=NOISY))
    assert lookup(client)["status"] == "unknown"  # no raw index at all
    raw(db)
    found = lookup(client)
    assert (found["status"], found["total"], found["alerted"]) == ("found", 4, 1)
    assert [bool(r["alerts"]) for r in found["rows"]] == [False, False, True, False]
    assert lookup(client, text="absent")["status"] == "none"
    assert lookup(client, end=DAY + 9 * 3600)["status"] == "partial"
    assert lookup(client, log="mail.log")["status"] == "not_held"
    assert lookup(client, log="dns.log")["status"] == "not_collected"
    assert lookup(client, server=MAIL)["status"] == "unknown"
    db.with_name("raw.db").write_bytes(b"not a database" * 500)
    assert lookup(client)["status"] == "failed"
    kept = [r["status"] for r in client.get("/api/soc/incidents/1").json()["lookups"]]
    assert kept == ["unknown", "found", "none", "partial", "not_held", "not_collected", "unknown", "failed"]
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        sqlite3.connect(db).execute("DELETE FROM lookup")


def test_only_real_lookups_count_as_verified(workbench, raw):
    _, db, client = workbench(alert(3600, srcip=WEB, log=NOISY), alert(5, server=MAIL))
    raw(db)
    number = next(i["id"] for i in client.get("/api/soc/incidents").json()["items"] if i["server"] == WEB)
    good = lookup(client, incident=number)
    partial, filtered = lookup(client, end=DAY + 9 * 3600, incident=number), lookup(client, text="quiet", incident=number)
    other = lookup(client, incident=3 - number)

    def save(question, *lookups, **more):
        return send(client, number, "answers", question=question, result="not_found", observation="raw_checked",
                    note="n", lookups=[x["id"] for x in lookups], **more)
    assert save("Q3", partial).status_code == 422 and save("Q3", other).status_code == 422
    assert "글자로 거른" in save("Q3", filtered).json()["message"]
    # What the caller claims about the span is replaced by what was looked up.
    answers = save("Q3", good, source_ref="거짓", checked_from=0, checked_to=9e10).json()["answers"]
    assert answers["Q3"]["source_ref"] == f"{WEB} auth.log"
    assert [answers["Q3"]["checked_from"], answers["Q3"]["checked_to"]] == [DAY, DAY + 3 * 3600]
    assert answer(client, number, "Q2", "not_found", "raw_checked").status_code == 200
    page = client.get(f"/soc/incidents/{number}/report").text
    assert "시스템 조회 기록 1번" in page and "시스템이 확인하지 않음" in page


def test_raw_lines_are_stored_from_the_index_and_escaped(workbench, raw):
    _, db, client = workbench(alert(3600, log=NOISY))
    sha = raw(db)["files"]["gather/web/logs/auth.log"]
    body = {"question": "Q3", "result": "suspicious", "observation": "alerts_only", "note": "n"}
    assert "조회하지 않은" in send(client, 1, "answers", **body, raw_lines=[{"sha256": sha, "no": 2}]).json()["message"]
    lookup(client, end=DAY + 1800)  # shows lines 1 and 2 only
    assert send(client, 1, "answers", **body, raw_lines=[{"sha256": sha, "no": 3}]).status_code == 422
    assert send(client, 1, "answers", **body, raw_lines=[{"sha256": sha, "no": 99}]).status_code == 422
    saved = send(client, 1, "answers", **body, raw_lines=[{"sha256": sha, "no": 2}]).json()
    assert saved["answers"]["Q3"]["raw_lines"][0]["text"] == QUIET
    page = client.get("/soc/incidents/1/report").text
    assert "<img" not in page and "&lt;img src=x&gt;" in page
    source = client.get("/api/soc/alerts/1").json()["source"]
    assert source["state"] == "held" and source["line"]["no"] == 3


def test_raw_lines_must_come_from_this_incidents_lookups(workbench, tmp_path):
    other = "Jan  1 00:10:00 mail postfix[3]: other server\n"
    for host, text in (("web", LOG), ("mail", other)):
        folder = tmp_path / "two" / "gather" / host / "logs"
        folder.mkdir(parents=True)
        (folder / "auth.log").write_text(text, "utf-8")
    sha = {h: hashlib.sha256(t.encode()).hexdigest() for h, t in (("web", LOG), ("mail", other))}
    _, db, client = workbench(alert(0, srcip=VPN), alert(5, server=MAIL, srcip=VPN))
    rawlog.build(tmp_path / "two", db.with_name("raw.db"), {
        "dataset": "s", "license": "none", "origin": "t", "year": 2030,
        "hosts": {"web": {"ip": WEB, "logs": ["auth.log"]}, "mail": {"ip": MAIL, "logs": ["auth.log"]}},
        "files": {f"gather/{h}/logs/auth.log": v for h, v in sha.items()}})
    numbers = {i["server"]: i["id"] for i in client.get("/api/soc/incidents").json()["items"]}
    mine, theirs = numbers[WEB], numbers[MAIL]
    line = {"sha256": sha["mail"], "no": 1}
    body = {"result": "benign", "observation": "alerts_only", "note": "n", "raw_lines": [line]}
    lookup(client, server=MAIL, incident=theirs)  # looked up for another incident only
    assert send(client, mine, "answers", question="Q1", **body).status_code == 422
    lookup(client, server=MAIL, incident=mine)
    assert send(client, mine, "answers", question="Q1", **body).json()["answers"]["Q1"]["raw_lines"][0]["server"] == MAIL
    assert "이 사건의 서버" in send(client, mine, "answers", question="Q3", **body).json()["message"]


def test_changed_or_unapproved_raw_files_are_refused(tmp_path, raw):
    folder = tmp_path / "raw" / "gather" / "web" / "logs"
    (folder / "auth.log").write_text(LOG + "x", "utf-8")
    with pytest.raises(store.StoreError, match="내용이 다릅니다"):
        raw(tmp_path / "soc.db")
    assert not (tmp_path / "raw.db").exists()


@pytest.mark.parametrize(("line", "second"), [
    ("Jan  1 00:00:07 web x", 7), ('1.2.3.4 - - [01/Jan/2030:01:00:07 +0100] "GET /"', 7),
    ("[Tue Jan 01 00:00:07.500000 2030] [x]", 7.5), ("type=USER msg=audit(1893456007.250:1): x", 7.25),
    ("2030-01-01 00:00:07 user/192.0.2.1 x", 7)])
def test_raw_log_times_are_utc(line, second):
    assert rawlog.line_time(line, 2030) == DAY + second


# --- relations, reasons and coverage ------------------------------------------

def with_groups(item, *groups):
    item["rule"]["groups"] = list(groups)
    return item


def test_relations_come_only_from_recorded_fields(workbench):
    eve = {"src_ip": "10.0.0.50", "dest_ip": "8.8.8.8"}
    _, _, client = workbench(
        alert(0, srcip=VPN), alert(1, location="/var/log/suricata/eve.json", **eve), alert(2),
        with_groups(alert(3, log="Jan  1 00:00:03 web su[1]: + /dev/pts/1 www-data:kim", srcuser="www", dstuser="data:kim"), "su"))
    graph = client.get("/api/soc/graph").json()
    assert {(e["kind"], e["a"], e["b"], e["n"], e["forward"]) for e in graph["edges"]} == {
        ("record", "asset:vpn", "asset:web", 1, 1), ("packet", "ip:10.0.0.50", "public", 1, 1),
        ("switch", "account:kim", "account:www-data", 1, 0),
        ("account", "account:kim", "asset:web", 1, 1), ("account", "account:www-data", "asset:web", 1, 1)}
    node = {n["id"]: n for n in graph["nodes"]}
    assert node["asset:web"]["alerts"] == graph["alerts"] == 4 and not node["ip:10.0.0.50"]["listed"]
    found = client.get("/api/soc/graph/edge", params={"kind": "packet", "a": "public", "b": "ip:10.0.0.50"}).json()
    assert (found["total"], found["a_to_b"], found["b_to_a"]) == (1, 0, 1)
    assert client.get("/api/soc/graph", params={"begin": DAY + 1, "end": DAY + 2}).json()["alerts"] == 2


def test_reasons_are_observable_and_order_the_queue(workbench):
    late = insight.LEARNING
    _, _, client = workbench(
        alert(0), alert(0, server=MAIL), alert(0, server=VPN), alert(20_000, level=7),
        with_groups(alert(late - 100, server=MAIL, srcuser="a", dstuser="root"), "sudo"),
        *[alert(40_000 + i, server=s, srcip="10.0.0.50") for i, s in enumerate((WEB, MAIL, VPN))])
    queue = client.get("/api/soc/incidents").json()["items"]
    keys = {i["id"]: [r["key"] for r in i["reasons"]] for i in queue}
    assert sorted(map(tuple, keys.values())) == [(), (), (), ("high",), ("privilege",), ("spread",), ("spread",), ("spread",)]
    assert [len(i["reasons"]) for i in queue] == [1] * 5 + [0] * 3
    only = client.get("/api/soc/incidents", params={"reason": "privilege"}).json()
    assert only["total"] == 1 and only["items"][0]["reasons"][0]["detail"] == "a → root"


def test_a_detection_is_new_only_after_the_learning_period(workbench):
    _, _, client = workbench(alert(0), *[
        {**alert(0, rule=r, text=r), "@timestamp": f"2030-01-0{d}T10:00:00.000000Z"} for d, r in ((1, "100"), (1, "early"), (3, "late"), (3, "early"))])
    new = [r["detail"] for i in client.get("/api/soc/incidents").json()["items"] for r in i["reasons"] if r["key"] == "new_rule"]
    assert new == ["late"]


def test_one_filter_gives_one_answer_on_every_panel(workbench):
    """Totals, graph, evidence and the linked list must describe the same alerts."""
    _, _, client = workbench(alert(0, srcip=VPN), alert(1, srcip=VPN, level=7), alert(9_000), alert(5, server=MAIL, srcip=VPN),
                             alert(30_000, server=MAIL))
    get = lambda path, **q: client.get(f"/api/soc/{path}", params=q).json()
    everything = get("situation")
    assert (everything["incidents"], everything["alerts"]["analyzed"], everything["levels"]) == (4, 5, {"5": 4, "7": 1, "10": 0})
    for q in ({"server": WEB}, {"server": MAIL}, {"server": WEB, "begin": DAY, "end": DAY + 60}, {"begin": DAY + 20_000}, {"server": "10.9.9.9"}):
        found = get("situation", **q)
        assert found["incidents"] == sum(found["states"].values()) == get("incidents", **q)["total"]
        assert found["alerts"]["analyzed"] == get("graph", **q)["alerts"]
        for key, n in found["reasons"].items():
            assert n == get("incidents", reason=key, **q)["total"]
        for level, n in found["levels"].items():
            assert n == get("incidents", level=level, **q)["total"]
    assert get("graph/node", key="asset:vpn", server=WEB)["total"] == 2 and get("graph/node", key="asset:vpn")["total"] == 3
    assert get("graph/edge", kind="record", a="asset:mail", b="asset:vpn", server=WEB)["total"] == 0
    series = get("situation", server=MAIL, begin=DAY + 20_000)["series"]
    assert sum(series["low"]) + sum(series["high"]) == 2  # the chart keeps the hours around a chosen range
    assert sum(series["incidents"]) == 2


def test_coverage_separates_no_alerts_from_no_logs(workbench, raw):
    _, db, client = workbench(alert(0), alert(0, server=MAIL))
    def cells(name):
        rows = client.get("/api/soc/situation").json()["coverage"]["rows"]
        return {k: (c["alerts"], c["state"]) for k, c in next(r for r in rows if r["name"] == name)["cells"].items()}
    assert cells("web")["auth"] == (1, "unknown")
    raw(db)
    assert cells("web")["auth"] == (1, "held") and cells("web")["mail"] == (0, "not_held")
    assert cells("web")["dns"] == (0, "not_collected") and cells(MAIL)["auth"] == (1, "unknown")


@pytest.mark.parametrize(("params", "total"), [
    ({"q": "%"}, 0), ({"q": "VPN"}, 1), ({"q": "#2"}, 1), ({"q": "Synth"}, 2), ({"level": 7}, 1),
    ({"server": MAIL}, 1), ({"begin": DAY + 100}, 1), ({"end": DAY + 50}, 1), ({"state": "closed"}, 0)])
def test_queue_filters(workbench, params, total):
    _, _, client = workbench(alert(0, srcip=VPN), alert(200, server=MAIL, level=8))
    found = client.get("/api/soc/incidents", params=params).json()
    assert found["total"] == len(found["items"]) == total


# --- storage upgrade ----------------------------------------------------------

def test_version_1_store_is_upgraded_with_its_records_and_a_backup(workbench):
    _, db, client = workbench(alert(0, srcip=VPN))
    answer(client, 1, "Q1", "suspicious", alerts=[1])
    old = sqlite3.connect(db)
    old.executescript("""DROP TRIGGER answer_update; DROP TRIGGER answer_delete; DROP TABLE lookup; DROP INDEX alert_text;
        ALTER TABLE asset DROP COLUMN zone; ALTER TABLE asset DROP COLUMN kind;
        ALTER TABLE answer DROP COLUMN raw_lines; ALTER TABLE answer DROP COLUMN lookups; PRAGMA user_version = 1;""")
    old.close()
    before = db.read_bytes()
    assert client.get("/api/soc/overview").status_code == 503
    backup = store.upgrade(db, lambda sha: {"basis": "b", "assets": [
        {"ip": VPN, "name": "vpn", "role": "r", "shared": True, "zone": "dmz", "kind": "vpn"}]})
    assert sqlite3.connect(backup).execute("PRAGMA user_version").fetchone()[0] == 1 and len(backup.read_bytes()) == len(before)
    detail = client.get("/api/soc/incidents/1").json()
    assert detail["answers"]["Q1"]["alerts"] == [1] and detail["answers"]["Q1"]["lookups"] == []
    assert detail["assets"][VPN]["zone"] == "dmz"
    assert store.upgrade(db, lambda sha: None) is None
    assert lookup(client)["status"] == "unknown"


def test_a_failed_upgrade_changes_nothing_and_names_the_backup_it_kept(workbench):
    _, db, client = workbench(alert(0, srcip=VPN))
    answer(client, 1, "Q1", "suspicious", alerts=[1])
    old = sqlite3.connect(db)
    old.executescript("""DROP TRIGGER answer_update; DROP TRIGGER answer_delete; DROP TABLE lookup; DROP INDEX alert_text;
        ALTER TABLE asset DROP COLUMN zone; ALTER TABLE asset DROP COLUMN kind;
        ALTER TABLE answer DROP COLUMN raw_lines; ALTER TABLE answer DROP COLUMN lookups; PRAGMA user_version = 1;""")
    old.close()
    before = db.read_bytes()

    def unreadable(sha):
        raise OSError("asset file")
    with pytest.raises(OSError):
        store.upgrade(db, unreadable)
    assert db.read_bytes() == before
    with pytest.raises(store.StoreError, match="soc.db.v1"):
        store.upgrade(db, lambda sha: None)
    assert db.read_bytes() == before


def as_version_2(db, closed=False):
    """Turn a store into one written before revisions were kept."""
    old = sqlite3.connect(db)
    if closed:
        old.execute("INSERT INTO decision (incident, kind, reason, next_steps, snapshot, at) "
                    "VALUES (1, 'benign', '이전 기준으로 종결', '', '{}', 1)")
        old.execute("UPDATE incident SET state = 'closed', revision = revision + 1 WHERE id = 1")
    old.executescript("ALTER TABLE answer DROP COLUMN revision; ALTER TABLE link_review DROP COLUMN revision; "
                      "PRAGMA user_version = 2;")
    old.close()


def test_version_2_store_gains_revisions_and_old_regrouping_asks_again(closable):
    _, db, client = closable(alert(0, srcip=VPN), alert(10, server=MAIL, srcip=VPN), alert(14000, srcip=WEB))
    mail = client.get("/api/soc/incidents/1").json()["elsewhere"][0]["incident"]
    fill_benign(client, 1, 1)
    send(client, 1, "links", other=mail, verdict="linked")
    send(client, 1, "links", other=mail, verdict="undone")
    fill_benign(client, 1, 1)  # answered after the unlink; the old store only knew this by the clock
    third = max(i["id"] for i in client.get("/api/soc/incidents").json()["items"])
    fill_benign(client, third, 3)
    as_version_2(db)
    kept = sqlite3.connect(db).execute("SELECT count(*) FROM answer").fetchone()[0]
    assert client.get("/api/soc/overview").status_code == 503
    backup = store.upgrade(db, lambda sha: None)
    assert backup.name == "soc.db.v2" and sqlite3.connect(backup).execute("PRAGMA user_version").fetchone()[0] == 2
    assert sqlite3.connect(db).execute("SELECT count(*), count(revision) FROM answer").fetchone() == (kept, 0)
    # No clock decides the order of old rows: an incident that was regrouped asks again.
    code, reasons = blockers(client, 1)
    assert code == 422 and all("사건이 바뀜" in r for r in reasons) and len(reasons) == 5
    assert blockers(client, third)[0] == 200  # never regrouped: old answers still count
    fill_benign(client, 1, 1)
    assert blockers(client, 1)[0] == 200
    assert store.upgrade(db, lambda sha: None) is None


def test_a_decision_from_older_rules_is_kept_and_shown_as_such(closable):
    _, db, client = closable(alert(0, srcip=WEB), alert(60))
    assert answer(client, 1, "Q3", "not_found", "raw_checked").status_code == 200  # typed, allowed back then
    as_version_2(db, closed=True)
    store.upgrade(db, lambda sha: None)
    detail = client.get("/api/soc/incidents/1").json()
    assert detail["incident"]["state"] == "closed" and detail["decisions"][-1]["kind"] == "benign"
    report = client.get("/soc/incidents/1/report").text
    assert "판단: 정상 확인" in report and "그때의 기준으로 내린 판단" in report
    assert "지금의 기준으로는 이 판단을 다시 내릴 수 없습니다" in report
    assert "판단 당시의 확인 결과가 기록되지 않은 이전 형식의 판단입니다" in report
    assert "현재 기준으로 확인하지 못한 사항" in report and "분석가의 원본 확인 기록" in report


# --- web boundary -----------------------------------------------------------

def test_report_escapes_every_untrusted_value(workbench):
    attack = "<script>alert(1)</script><img src=x onerror=alert(2)>"
    _, _, client = workbench(alert(0, log=attack, text=attack, rule=attack, location=attack, srcuser=attack))
    answer(client, 1, "Q3", "suspicious", alerts=[1], note=attack)
    send(client, 1, "decisions", kind="handoff", reason=attack, next_steps=attack)
    page = client.get("/soc/incidents/1/report")
    assert "<script" not in page.text and "<img" not in page.text and "&lt;script&gt;" in page.text
    assert "default-src 'none'" in page.headers["content-security-policy"]
    source = "".join(p.read_text("utf-8") for p in (ROOT / "frontend/soc").glob("*.js"))
    assert len(source) > 50_000 and not any(sink in source for sink in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval("))


def test_only_local_same_origin_json_requests_can_write(workbench):
    _, db, client = workbench(alert(0))
    body = {"revision": 0, "kind": "handoff", "reason": "r", "next_steps": "n"}
    url = "/api/soc/incidents/1/decisions"
    remote = TestClient(create_app(db), base_url=LOCAL["base_url"], client=("203.0.113.5", 1))
    assert remote.get("/api/soc/overview").status_code == 403
    assert client.get("/api/soc/overview", headers={"host": "evil.example"}).status_code == 403
    assert client.post(url, json=body, headers={"origin": "https://evil.example"}).status_code == 403
    assert client.post(url, content=json.dumps(body), headers={"content-type": "text/plain"}).status_code == 415
    assert client.post(url, json={**body, "reason": "r" * 70_000}).status_code == 413
    assert client.get("/api/soc/incidents/1").json()["incident"]["revision"] == 0
    assert client.post(url, json=body, headers={"origin": LOCAL["base_url"]}).status_code == 200


def test_only_listed_files_are_served(workbench):
    _, _, client = workbench(alert(0))
    page = client.get("/soc/")
    assert "unsafe" not in page.headers["content-security-policy"]
    for name in ("app.js", "style.css", "vendor/d3.min.js"):
        assert client.get(f"/soc/static/{name}").status_code == 200
    for name in ("index.html", "../../app/soc/web.py", "%2e%2e/index.html", "vendor/d3.LICENSE", "/etc/hosts"):
        assert client.get(f"/soc/static/{name}").status_code == 404
    assert hashlib.sha256((ROOT / "frontend/soc/vendor/d3.min.js").read_bytes()).hexdigest() == (
        "f2094bbf6141b359722c4fe454eb6c4b0f0e42cc10cc7af921fc158fceb86539")
    assert "Mike Bostock" in (ROOT / "frontend/soc/vendor/d3.LICENSE").read_text("utf-8")


def test_new_module_reuses_only_the_approved_existing_code():
    allowed = {"app.soc", "app.local_request_security", "app.web_ui"}
    for path in (ROOT / "app/soc").glob("*.py"):
        for node in ast.walk(ast.parse(path.read_text("utf-8"))):
            names = [node.module] if isinstance(node, ast.ImportFrom) else (
                [n.name for n in node.names] if isinstance(node, ast.Import) else [])
            assert all(n in allowed or n.startswith("app.soc.") for n in names if n.startswith("app")), path


def test_question_ids_match_the_request_schema():
    assert list(rules.QUESTION_IDS) == ["Q1", "Q2", "Q3", "Q4", "Q5", "Q6"]
