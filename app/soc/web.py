"""Loopback-only web application for the SOC workbench."""

import argparse
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import quote

from fastapi import FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
import uvicorn

from app.local_request_security import classify_local_request
from app.soc import report, rules, store
from app.web_ui import _fixed_asset

HOST = "127.0.0.1"
MAX_BODY_BYTES = 64 * 1024
_STATUS = {"NOT_FOUND": 404, "STALE": 409, "NO_STORE": 503}

Note = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]
Revision = Annotated[int, Field(ge=0)]
RowId = Annotated[int, Field(ge=1, lt=2**53)]


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class AnswerBody(_Body):
    revision: Revision
    question: Literal["Q1", "Q2", "Q3", "Q4", "Q5", "Q6"]
    result: Literal["benign", "suspicious", "not_found", "not_applicable", "unchecked"]
    observation: Literal["raw_checked", "alerts_only", "query_failed", "not_collected", "unknown"]
    note: Note = ""
    source_ref: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)] = ""
    checked_from: Annotated[float, Field(ge=0, lt=1e11, allow_inf_nan=False)] | None = None
    checked_to: Annotated[float, Field(ge=0, lt=1e11, allow_inf_nan=False)] | None = None
    alerts: Annotated[list[RowId], Field(max_length=20)] = []
    assets: Annotated[list[Annotated[str, StringConstraints(max_length=64)]], Field(max_length=20)] = []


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


def create_app(db_path):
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
        return _fixed_asset("soc/index.html", "text/html")

    @app.get("/soc/app.js")
    def script():
        return _fixed_asset("soc/app.js", "text/javascript")

    @app.get("/soc/style.css")
    def style():
        return _fixed_asset("soc/style.css", "text/css")

    @app.get("/api/soc/overview")
    def overview():
        with store.opened(db_path) as db:
            result = store.overview(db)
        result["labels"] = {
            "results": rules.RESULTS, "observations": rules.OBSERVATIONS, "decisions": rules.DECISIONS,
            "questions": [vars(q) for q in rules.QUESTIONS]}
        return result

    @app.get("/api/soc/incidents")
    def incidents(state: Literal["new", "investigating", "closed", "handed_off"] | None = None,
                  server: Annotated[str | None, Query(max_length=64)] = None,
                  sort: Literal["level", "time", "recent", "alerts"] = "level",
                  offset: Annotated[int, Query(ge=0, le=10**6)] = 0):
        with store.opened(db_path) as db:
            return store.queue(db, state=state, server=server, sort=sort, offset=offset)

    @app.get("/api/soc/incidents/{number}")
    def incident(number: RowId):
        with store.opened(db_path) as db:
            return store.detail(db, number)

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
            return store.alert(db, number)

    @app.post("/api/soc/incidents/{number}/answers")
    def answer(number: RowId, body: AnswerBody):
        with store.opened(db_path, write=True) as db:
            store.save_answer(db, number, body.revision, body.model_dump(exclude={"revision"}))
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


def main(argv=None):
    parser = argparse.ArgumentParser(prog="python -m app.soc.web")
    parser.add_argument("--db", type=Path, default=None)
    parser.add_argument("--port", type=int, default=8010)
    args = parser.parse_args(argv)
    db_path = args.db or store.default_path()
    try:
        with store.opened(db_path):
            pass
    except store.StoreError as error:
        print(error)
        return 1
    print(f"http://{HOST}:{args.port}/soc/ 을 여십시오. 종료: Ctrl+C")
    uvicorn.run(create_app(db_path), host=HOST, port=args.port, log_level="warning",
                proxy_headers=False, server_header=False)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
