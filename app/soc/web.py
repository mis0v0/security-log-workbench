"""Loopback-only web application for the SOC workbench."""

import argparse
import json
from pathlib import Path
import sqlite3
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
import uvicorn

from app.local_request_security import classify_local_request
from app.soc import insight, load, rawlog, report, rules, store
from app.web_ui import _HEADERS

HOST = "127.0.0.1"
MAX_BODY_BYTES = 64 * 1024
FRONTEND = Path(__file__).resolve().parents[2] / "frontend/soc"
ASSETS = {"app.js": "text/javascript", "ui.js": "text/javascript", "graph.js": "text/javascript",
          "charts.js": "text/javascript", "overview.js": "text/javascript", "queue.js": "text/javascript",
          "incident.js": "text/javascript", "logs.js": "text/javascript", "style.css": "text/css",
          "vendor/d3.min.js": "text/javascript"}
_STATUS = {"NOT_FOUND": 404, "STALE": 409, "NO_STORE": 503}

Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]
Revision = Annotated[int, Field(ge=0)]
RowId = Annotated[int, Field(ge=1, lt=2**53)]
Moment = Annotated[float, Field(ge=0, lt=1e11, allow_inf_nan=False)]
Key = Annotated[str, Query(max_length=600)]
Server = Annotated[str | None, Query(max_length=64)]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RawLine(_Body):
    sha256: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
    no: RowId


class LookupBody(_Body):
    incident: RowId | None = None
    server: Annotated[str, StringConstraints(max_length=64)]
    log: Annotated[str, StringConstraints(max_length=300)]
    begin: Moment
    end: Moment
    text: Annotated[str, StringConstraints(max_length=200)] = ""
    offset: Annotated[int, Field(ge=0, le=10**7)] = 0


class AnswerBody(_Body):
    revision: Revision
    question: Literal["Q1", "Q2", "Q3", "Q4", "Q5", "Q6"]
    result: Literal["benign", "suspicious", "not_found", "not_applicable", "unchecked"]
    observation: Literal["raw_checked", "alerts_only", "query_failed", "not_collected", "unknown"]
    note: Note = ""
    source_ref: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] = ""
    checked_from: Moment | None = None
    checked_to: Moment | None = None
    alerts: Annotated[list[RowId], Field(max_length=20)] = []
    assets: Annotated[list[Annotated[str, StringConstraints(max_length=64)]], Field(max_length=20)] = []
    raw_lines: Annotated[list[RawLine], Field(max_length=20)] = []
    lookups: Annotated[list[RowId], Field(max_length=50)] = []


class LinkBody(_Body):
    revision: Revision
    other: RowId
    verdict: Literal["linked", "unrelated", "undone"]
    note: Note = ""


class DecisionBody(_Body):
    revision: Revision
    kind: Literal["benign", "false_positive", "handoff", "compromise_suspected", "insufficient", "reopen"]
    reason: Note
    next_steps: Note = ""


def _refuse(status, code, message, reasons=()):
    return JSONResponse({"code": code, "message": message, "reasons": list(reasons)}, status,
                        headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


def _asset(name, media_type):
    return Response((FRONTEND / name).read_bytes(), media_type=media_type, headers=_HEADERS)


def create_app(db_path, raw_path=None):
    db_path = Path(db_path)
    raw_path = Path(raw_path) if raw_path else db_path.with_name("raw.db")
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def local_only(request: Request, call_next):
        reason = classify_local_request(request)
        if reason:
            return _refuse(403, reason, "이 컴퓨터에서 연 화면의 요청만 받습니다.")
        if request.method not in ("GET", "HEAD"):
            # A JSON content type cannot be sent cross-site without a preflight.
            if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
                return _refuse(415, "JSON_REQUIRED", "JSON 요청만 받습니다.")
            length = request.headers.get("content-length", "")
            if not length.isdecimal() or int(length) > MAX_BODY_BYTES:
                return _refuse(413, "BODY_TOO_LARGE", "요청이 너무 큽니다.")
        response = await call_next(request)
        response.headers.setdefault("Cache-Control", "no-store")
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        return response

    @app.exception_handler(store.StoreError)
    async def refused(_request, error):
        return _refuse(_STATUS.get(error.code, 422), error.code, str(error), error.reasons)

    @app.exception_handler(RequestValidationError)
    async def invalid(_request, _error):
        return _refuse(422, "INVALID", "입력 형식이 올바르지 않습니다.")

    @app.get("/")
    def home():
        return RedirectResponse("/soc/")

    @app.get("/soc/")
    def index():
        return _asset("index.html", "text/html")

    @app.get("/soc/static/{name:path}")
    def static(name: str):
        if name not in ASSETS:  # a fixed list, so a request never becomes a file path
            return _refuse(404, "NOT_FOUND", "그런 파일이 없습니다.")
        return _asset(name, ASSETS[name])

    def catalog():
        try:
            return rawlog.catalog(raw_path)
        except (sqlite3.Error, OSError):
            return None

    @app.get("/api/soc/overview")
    def overview():
        with store.opened(db_path) as db:
            result = store.overview(db)
            result["reasons"] = insight.reasons(db_path, db)
        result["labels"] = {
            "results": rules.RESULTS, "observations": rules.OBSERVATIONS, "decisions": rules.DECISIONS,
            "questions": [vars(q) for q in rules.QUESTIONS], "reasons": insight.REASONS,
            "relations": insight.RELATIONS, "lookups": rawlog.STATUSES}
        return result

    @app.get("/api/soc/situation")
    def situation(server: Server = None, begin: Moment | None = None, end: Moment | None = None):
        """Totals for one common filter. Each number equals the list it links to."""
        chosen = {"server": server, "begin": begin, "end": end}
        with store.opened(db_path) as db:
            found = insight.reasons(db_path, db)
            rows = store.queue(db, found, **chosen, limit=10**6)["items"]
            return {"series": insight.series(db_path, db, server=server),
                    "coverage": insight.coverage(db_path, db, catalog()),
                    "incidents": len(rows), "alerts": store.alert_counts(db, **chosen),
                    "states": {key: sum(i["state"] == key for i in rows)
                               for key in ("new", "investigating", "handed_off", "closed")},
                    "levels": {at: sum(i["max_level"] >= at for i in rows) for at in (5, 7, 10)},
                    "reasons": {key: sum(any(r["key"] == key for r in i["reasons"]) for i in rows)
                                for key in insight.REASONS}}

    @app.get("/api/soc/graph")
    def graph(incident: RowId | None = None, begin: Moment | None = None, end: Moment | None = None,
              server: Server = None):
        with store.opened(db_path) as db:
            return insight.graph(db_path, db, incident=incident, begin=begin, end=end, server=server)

    @app.get("/api/soc/graph/edge")
    def graph_edge(kind: Literal["packet", "record", "account", "switch"], a: Key, b: Key,
                   incident: RowId | None = None, begin: Moment | None = None, end: Moment | None = None,
                   server: Server = None):
        with store.opened(db_path) as db:
            return insight.edge_evidence(db_path, db, kind, a, b, incident=incident, begin=begin, end=end, server=server)

    @app.get("/api/soc/graph/node")
    def graph_node(key: Key, incident: RowId | None = None, begin: Moment | None = None, end: Moment | None = None,
                   server: Server = None):
        with store.opened(db_path) as db:
            return insight.node_evidence(db_path, db, key, incident=incident, begin=begin, end=end, server=server)

    @app.get("/api/soc/raw")
    def raw_catalog():
        return {"catalog": catalog()}

    @app.post("/api/soc/raw/lookup")
    def raw_lookup(body: LookupBody):
        if body.begin > body.end:
            return _refuse(422, "INVALID", "시간 범위의 시작이 끝보다 늦습니다.")
        with store.opened(db_path, raw=raw_path) as db:
            result = rawlog.search(raw_path, body.server, body.log, body.begin, body.end, body.text, body.offset, db)
        with store.opened(db_path, write=True) as db:
            result["id"] = store.record_lookup(db, body.incident, result)
        return result

    @app.get("/api/soc/incidents")
    def incidents(state: Literal["new", "investigating", "closed", "handed_off"] | None = None,
                  server: Annotated[str | None, Query(max_length=64)] = None,
                  reason: Literal["privilege", "high", "spread", "new_rule"] | None = None,
                  level: Annotated[int, Query(ge=0, le=16)] = 0,
                  begin: Moment | None = None, end: Moment | None = None,
                  q: Annotated[str, Query(max_length=200)] = "",
                  sort: Literal["priority", "level", "time", "recent", "alerts"] = "priority",
                  offset: Annotated[int, Query(ge=0, le=10**6)] = 0):
        with store.opened(db_path) as db:
            result = store.queue(db, insight.reasons(db_path, db), state=state, server=server, reason=reason,
                                 level=level, begin=begin, end=end, text=q.strip(), sort=sort, offset=offset)
            result["shapes"] = insight.shape(db_path, db, [i["id"] for i in result["items"]])
            return result

    @app.get("/api/soc/incidents/{number}")
    def incident(number: RowId):
        with store.opened(db_path) as db:
            detail = store.detail(db, number)
            if "moved_to" not in detail:
                detail["reasons"] = insight.reasons(db_path, db).get(number, [])
            return detail

    @app.get("/api/soc/incidents/{number}/alerts")
    def incident_alerts(number: RowId, rule: Annotated[str | None, Query(max_length=512)] = None,
                        text: Annotated[str | None, Query(max_length=2048)] = None,
                        location: Annotated[str | None, Query(max_length=512)] = None,
                        member: RowId | None = None, offset: Annotated[int, Query(ge=0, le=10**7)] = 0):
        with store.opened(db_path) as db:
            return store.alerts(db, number, rule=rule, text=text, location=location, member=member, offset=offset)

    @app.get("/api/soc/alerts/{number}")
    def one_alert(number: RowId):
        with store.opened(db_path) as db:
            item = store.alert(db, number)
        item["accounts"] = insight.accounts(item["groups"], item["full_log"], item["src_account"], item["dst_account"])
        item["source"] = rawlog.locate(raw_path, item["server"], item["location"], item["full_log"], item["ts"])
        return item

    @app.post("/api/soc/incidents/{number}/answers")
    def answer(number: RowId, body: AnswerBody):
        with store.opened(db_path, write=True) as db:
            answer = body.model_dump(exclude={"revision"})
            if body.raw_lines:
                try:
                    answer["raw_lines"] = rawlog.lines(raw_path, [(r.sha256, r.no) for r in body.raw_lines])
                except (sqlite3.Error, OSError):
                    raise store.StoreError("원본 로그를 읽지 못해 근거로 저장할 수 없습니다.") from None
            store.save_answer(db, number, body.revision, answer)
            return store.detail(db, number)

    @app.post("/api/soc/incidents/{number}/links")
    def link(number: RowId, body: LinkBody):
        with store.opened(db_path, write=True) as db:
            store.review_link(db, number, body.revision, body.other, body.verdict, body.note)
            return store.detail(db, number)

    @app.post("/api/soc/incidents/{number}/decisions")
    def decision(number: RowId, body: DecisionBody):
        with store.opened(db_path, write=True) as db:
            store.decide(db, number, body.revision, body.kind, body.reason, body.next_steps)
            return store.detail(db, number)

    @app.get("/soc/incidents/{number}/report")
    def handoff_report(number: RowId, download: bool = False):
        with store.opened(db_path) as db:
            detail = store.detail(db, number)
            if "moved_to" in detail:
                return RedirectResponse(f"/soc/incidents/{detail['moved_to']}/report")
            ids = sorted({i for a in detail["answers"].values() for i in a["alerts"]})
            html = report.render(detail, store.overview(db), [store.alert(db, i) for i in ids])
        headers = {"Content-Security-Policy": report.CSP, "Referrer-Policy": "no-referrer"}
        if download:
            name = quote(f"사건-{number}-인수인계.html")
            headers["Content-Disposition"] = f"attachment; filename=\"incident-{number}.html\"; filename*=UTF-8''{name}"
        return HTMLResponse(html, headers=headers)

    return app


def approved_assets(sha256):
    dataset = load.APPROVED.get(sha256)
    return json.loads(dataset.assets.read_text("utf-8")) if dataset and dataset.assets else None


def main(argv=None):
    parser = argparse.ArgumentParser(prog="python -m app.soc.web")
    parser.add_argument("--db", type=Path, default=None)
    parser.add_argument("--raw", type=Path, default=None, help="원본 로그 색인 (기본: 저장소 옆의 raw.db)")
    parser.add_argument("--port", type=int, default=8010)
    args = parser.parse_args(argv)
    db_path = args.db or store.default_path()
    try:
        backup = store.upgrade(db_path, approved_assets)
        if backup:
            print(f"저장소를 새 형식으로 바꿨습니다. 이전 저장소는 {backup}에 그대로 있습니다.")
        with store.opened(db_path) as db:
            insight.reasons(db_path, db)  # parse once now, so the first screen is quick
    except store.StoreError as error:
        print(error)
        return 1
    print(f"http://{HOST}:{args.port}/soc/ 을 여십시오. 종료: Ctrl+C")
    uvicorn.run(create_app(db_path, args.raw), host=HOST, port=args.port, log_level="warning",
                proxy_headers=False, server_header=False)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
