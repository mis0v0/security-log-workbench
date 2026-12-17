"""SOC-1 controlled cases: copies, grouping, links, closure rules, storage, web boundary."""

import ast
import json
from pathlib import Path
import sqlite3

from fastapi.testclient import TestClient
import pytest

from app.soc import load, rules, store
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
        body = {**RAW, "checked_from": detail["begin"], "checked_to": detail["end"], **body}
    return send(client, number, "answers", question=question, result=result,
                **{"observation": observation, "note": "확인함", **body})


def fill_benign(client, number, evidence):
    assert answer(client, number, "Q1", "benign", assets=[WEB], alerts=[evidence]).status_code == 200
    for question in ("Q2", "Q3", "Q6"):
        assert answer(client, number, question, "not_found", "raw_checked").status_code == 200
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

def test_benign_closure_is_possible_when_everything_is_confirmed(workbench):
    _, _, client = workbench(alert(0, srcip=WEB, log="backup"), alert(60))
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
def test_one_weak_answer_blocks_benign_closure(workbench, question, result, change):
    _, _, client = workbench(alert(0), alert(60))
    fill_benign(client, 1, 1)
    assert answer(client, 1, question, result, **change).status_code == 200
    blocked = send(client, 1, "decisions", kind="benign", reason="r")
    assert blocked.status_code == 422 and blocked.json()["reasons"][0].startswith(question)


def test_linking_after_the_raw_check_reopens_the_question(workbench):
    _, _, client = workbench(alert(0), alert(4000))
    fill_benign(client, 1, 1)
    detail = send(client, 1, "links", other=2, verdict="linked").json()
    assert [r[:2] for r in detail["evaluation"]["blocked"]["benign"]] == ["Q2", "Q3", "Q6"]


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


# --- web boundary -----------------------------------------------------------

def test_report_escapes_every_untrusted_value(workbench):
    attack = "<script>alert(1)</script><img src=x onerror=alert(2)>"
    _, _, client = workbench(alert(0, log=attack, text=attack, rule=attack, location=attack, srcuser=attack))
    answer(client, 1, "Q3", "suspicious", alerts=[1], note=attack)
    send(client, 1, "decisions", kind="handoff", reason=attack, next_steps=attack)
    page = client.get("/soc/incidents/1/report")
    assert "<script" not in page.text and "<img" not in page.text and "&lt;script&gt;" in page.text
    assert "default-src 'none'" in page.headers["content-security-policy"]
    source = (ROOT / "frontend/soc/app.js").read_text("utf-8")
    assert not any(sink in source for sink in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval("))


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


def test_new_module_reuses_only_the_approved_existing_code():
    allowed = {"app.soc", "app.local_request_security", "app.web_ui"}
    for path in (ROOT / "app/soc").glob("*.py"):
        for node in ast.walk(ast.parse(path.read_text("utf-8"))):
            names = [node.module] if isinstance(node, ast.ImportFrom) else (
                [n.name for n in node.names] if isinstance(node, ast.Import) else [])
            assert all(n in allowed or n.startswith("app.soc.") for n in names if n.startswith("app")), path


def test_question_ids_match_the_request_schema():
    assert list(rules.QUESTION_IDS) == ["Q1", "Q2", "Q3", "Q4", "Q5", "Q6"]
