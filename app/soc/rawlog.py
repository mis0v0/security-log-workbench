"""Read-only index of approved raw logs, kept apart from investigation records.

A lookup never answers just "nothing": it says whether the log is held on this
computer, whether the dataset collected it, and which time span it covers.
"""

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import sys
import time

from app.soc import store

APPROVED_FILES = Path(__file__).with_name("assets") / "ait_lds_russellmitchell.json"
PAGE = 100

STATUSES = {
    "found": "조회함, 기록 있음",
    "none": "조회함, 결과 없음",
    "partial": "일부 구간만 조회됨",
    "not_held": "수집되었지만 이 컴퓨터에 원문 없음",
    "not_collected": "이 자료에 수집되지 않음",
    "unknown": "수집 여부를 알 수 없음",
    "failed": "조회 실패",
}

_SCHEMA = """
CREATE TABLE source (dataset TEXT, license TEXT, origin TEXT, imported_at REAL);
CREATE TABLE file (id INTEGER PRIMARY KEY, server TEXT NOT NULL, host TEXT NOT NULL, log TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE, rotation INTEGER NOT NULL, sha256 TEXT NOT NULL, lines INTEGER NOT NULL,
  first REAL, last REAL);
CREATE TABLE line (file INTEGER NOT NULL REFERENCES file(id), no INTEGER NOT NULL, ts REAL, text TEXT NOT NULL,
  PRIMARY KEY (file, no)) WITHOUT ROWID;
CREATE INDEX line_time ON line(file, ts);
CREATE TABLE collection (server TEXT NOT NULL, log TEXT NOT NULL, PRIMARY KEY (server, log));
"""

_MONTHS = {m: i for i, m in enumerate(
    "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(), 1)}
_SYSLOG = re.compile(r"^([A-Z][a-z]{2}) +(\d{1,2}) (\d\d):(\d\d):(\d\d) ")
_ACCESS = re.compile(r"\[(\d\d)/([A-Z][a-z]{2})/(\d{4}):(\d\d):(\d\d):(\d\d) ([+-]\d{4})\]")
_ERROR = re.compile(r"^\[[A-Z][a-z]{2} ([A-Z][a-z]{2}) (\d\d) (\d\d):(\d\d):(\d\d)(\.\d+)? (\d{4})\]")
_AUDIT = re.compile(r"msg=audit\((\d+\.\d+):\d+\)")
_ISO = re.compile(r"^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d) ")


def line_time(text, year):
    """UTC epoch seconds, or None. Logs without a zone are UTC per the dataset inventory."""
    if m := _AUDIT.search(text):
        return float(m[1])
    if m := _ACCESS.search(text):
        return datetime.strptime(" ".join(m.groups()), "%d %b %Y %H %M %S %z").timestamp()
    if m := _ISO.match(text):
        return datetime(*map(int, m.groups()), tzinfo=timezone.utc).timestamp()
    if m := _ERROR.match(text):
        when = datetime(int(m[7]), _MONTHS[m[1]], *(int(m[i]) for i in (2, 3, 4, 5)), tzinfo=timezone.utc)
        return when.timestamp() + float(m[6] or 0)
    if (m := _SYSLOG.match(text)) and m[1] in _MONTHS:
        return datetime(year, _MONTHS[m[1]], *(int(m[i]) for i in (2, 3, 4, 5)), tzinfo=timezone.utc).timestamp()
    return None


def build(root, db_path, approved):
    """Index every approved file under root. Any unknown or changed file stops the import."""
    root, db_path = Path(root).resolve(), Path(db_path)
    files = []
    for name, sha in approved["files"].items():
        path = (root / name).resolve()
        if not path.is_relative_to(root):
            raise store.StoreError(f"허용되지 않은 경로: {name}")
        if not path.is_file():
            continue
        data = path.read_bytes()
        if hashlib.sha256(data).hexdigest() != sha:
            raise store.StoreError(f"승인된 원본과 내용이 다릅니다: {name}")
        files.append((name, sha, data))
    if not files:
        raise store.StoreError("승인된 원본 로그를 찾지 못했습니다. gather 폴더가 있는 위치를 지정하십시오.")
    hosts = approved["hosts"]
    with store.new_file(db_path) as connection:
        connection.executescript(_SCHEMA)
        connection.execute("BEGIN")
        connection.execute("INSERT INTO source VALUES (?,?,?,?)",
                           (approved["dataset"], approved["license"], approved["origin"], time.time()))
        for host in hosts.values():
            connection.executemany("INSERT INTO collection VALUES (?,?)", [(host["ip"], log) for log in host["logs"]])
        for number, (name, sha, data) in enumerate(files, 1):
            _, host, _, log = name.split("/", 3)
            m = re.fullmatch(r"(.*?)(?:\.(\d+))?", log)
            rows, last_seen = [], None
            for no, raw in enumerate(data.split(b"\n"), 1):
                if raw.strip():
                    text = raw.decode("utf-8", "replace").rstrip("\r")
                    # A continuation line has no time of its own; it keeps its parent's.
                    last_seen = line_time(text, approved["year"]) or last_seen
                    rows.append((number, no, last_seen, text))
            times = [r[2] for r in rows if r[2] is not None]
            connection.execute("INSERT INTO file VALUES (?,?,?,?,?,?,?,?,?,?)",
                               (number, hosts[host]["ip"], host, m[1], name, int(m[2] or 0), sha, len(rows),
                                min(times, default=None), max(times, default=None)))
            connection.executemany("INSERT INTO line VALUES (?,?,?,?)", rows)
        connection.execute("PRAGMA user_version = 1")
        connection.execute("COMMIT")
    return {"files": len(files), "lines": sum(d.count(b"\n") for _, _, d in files)}


@contextmanager
def opened(path):
    connection = sqlite3.connect(f"{Path(path).absolute().as_uri()}?mode=ro", uri=True, timeout=5)
    connection.row_factory = sqlite3.Row
    try:
        if connection.execute("PRAGMA user_version").fetchone()[0] != 1:
            raise sqlite3.DatabaseError("version")
        yield connection
    finally:
        connection.close()


def alert_log(location):
    """Path below /var/log, as the dataset names it."""
    return location.removeprefix("/var/log/")


def catalog(raw_path):
    """What is held here and what the dataset collected. None means no raw index exists."""
    if not Path(raw_path).exists():
        return None
    with opened(raw_path) as db:
        source = dict(db.execute("SELECT dataset, license, origin FROM source").fetchone())
        held = {}
        for f in db.execute("SELECT server, log, rotation, lines, first, last FROM file ORDER BY server, log, first"):
            entry = held.setdefault((f["server"], f["log"]), {
                "server": f["server"], "log": f["log"], "lines": 0, "first": None, "last": None, "rotations": []})
            entry["lines"] += f["lines"]
            entry["rotations"].append(f["rotation"])
            for key, pick in (("first", min), ("last", max)):
                if f[key] is not None:
                    entry[key] = f[key] if entry[key] is None else pick(entry[key], f[key])
        collected = {}
        for c in db.execute("SELECT server, log FROM collection ORDER BY server, log"):
            collected.setdefault(c["server"], []).append(c["log"])
    for entry in held.values():
        numbers = sorted(entry.pop("rotations"))
        entry["complete"] = numbers == list(range(numbers[0], numbers[-1] + 1))
    return {"source": source, "held": list(held.values()), "collected": collected}


def availability(catalog_, server, log):
    """held, not_held, not_collected or unknown for one server's log."""
    if catalog_ is None or server not in catalog_["collected"]:
        return "unknown"
    if any(h["server"] == server and h["log"] == log for h in catalog_["held"]):
        return "held"
    return "not_held" if log in catalog_["collected"][server] else "not_collected"


def search(raw_path, server, log, begin, end, text="", offset=0, alert_db=None):
    """Look up one log. The status is decided here, never by the caller."""
    result = {"server": server, "log": log, "begin": begin, "end": end, "text": text, "offset": offset,
              "status": "failed", "covered": None, "total": 0, "alerted": None, "range_total": 0,
              "histogram": None, "rows": []}
    try:
        found = catalog(raw_path)
        state = availability(found, server, log)
        if state != "held":
            return {**result, "status": state}
        entry = next(h for h in found["held"] if h["server"] == server and h["log"] == log)
        with opened(raw_path) as db:
            ids = [r[0] for r in db.execute("SELECT id FROM file WHERE server = ? AND log = ?", (server, log))]
            marks = ",".join("?" * len(ids))
            where, args = f"l.file IN ({marks}) AND l.ts >= ? AND l.ts <= ?", [*ids, begin, end]
            result["range_total"] = db.execute(f"SELECT count(*) FROM line l WHERE {where}", args).fetchone()[0]
            if text:
                where += " AND instr(lower(l.text), lower(?)) > 0"
                args.append(text)
            result["total"] = db.execute(f"SELECT count(*) FROM line l WHERE {where}", args).fetchone()[0]
            rows = [dict(r) for r in db.execute(
                "SELECT l.file, l.no, l.ts, l.text, f.path, f.sha256 FROM line l JOIN file f ON f.id = l.file "
                f"WHERE {where} ORDER BY l.ts, f.rotation DESC, l.no LIMIT ? OFFSET ?", [*args, PAGE, offset])]
            if alert_db is not None:
                _mark_alerts(alert_db, raw_path, server, rows, result, where, args, begin, end)
        result["rows"] = rows
        # A log with whole seconds covers everything inside its last second.
        low = max(begin, entry["first"]) if entry["first"] is not None else None
        high = min(end, entry["last"] + 0.999) if entry["last"] is not None else None
        result["covered"] = [low, high] if low is not None and low <= high else None
        whole = entry["complete"] and result["covered"] == [begin, end]
        result["status"] = "partial" if not whole else "found" if result["total"] else "none"
        return result
    except (sqlite3.Error, OSError):
        return {**result, "status": "failed", "rows": [], "total": 0}


def _mark_alerts(alert_db, raw_path, server, rows, result, where, args, begin, end):
    for row in rows:
        row["alerts"] = [dict(a) for a in alert_db.execute(
            "SELECT id, rule_id, rule_text, level FROM alert WHERE json_extract(raw, '$.full_log') = ? "
            "AND +server = ? AND copy_of IS NULL ORDER BY id LIMIT 5", (row["text"], server))]
    # The range totals need both files in one statement. "+" keeps SQLite on the index of log texts.
    if not alert_db.execute("SELECT 1 FROM pragma_database_list WHERE name = 'rawlog'").fetchone():
        return
    bins, width = 60, max((end - begin) / 60, 1)
    silent, alerted = [0] * bins, [0] * bins
    for ts, hit in alert_db.execute(
            "SELECT l.ts, EXISTS (SELECT 1 FROM main.alert a WHERE json_extract(a.raw, '$.full_log') = l.text "
            f"AND +a.server = ?) FROM rawlog.line l WHERE {where}", [server, *args]):
        (alerted if hit else silent)[min(int((ts - begin) / width), bins - 1)] += 1
    result["alerted"] = sum(alerted)
    result["histogram"] = {"width": width, "silent": silent, "alerted": alerted}


def locate(raw_path, server, location, text, ts):
    """The raw line an alert was made from, if this computer holds it."""
    try:
        found = catalog(raw_path)
        if found is None:
            return {"state": "unknown", "line": None, "count": 0}
        rows = []
        if text:
            with opened(raw_path) as db:
                rows = [dict(r) for r in db.execute(
                    "SELECT f.log, f.path, l.no, l.ts FROM file f JOIN line l ON l.file = f.id WHERE f.server = ? "
                    "AND l.text = ? AND l.ts BETWEEN ? AND ?", (server, text, ts - 60, ts + 60))]
        if rows:
            return {"state": "held", "line": min(rows, key=lambda r: abs(r["ts"] - ts)), "count": len(rows)}
        return {"state": availability(found, server, alert_log(location)), "line": None, "count": 0}
    except (sqlite3.Error, OSError):
        return {"state": "unknown", "line": None, "count": 0}


def lines(raw_path, wanted):
    """Text of the exact lines an analyst pinned as evidence."""
    found = []
    with opened(raw_path) as db:
        for sha, no in wanted:
            row = db.execute("SELECT f.server, f.log, f.path, f.sha256, l.no, l.ts, l.text FROM line l "
                             "JOIN file f ON f.id = l.file WHERE f.sha256 = ? AND l.no = ?", (sha, no)).fetchone()
            if row is None:
                raise store.StoreError("근거로 고른 원본 행을 찾을 수 없습니다.")
            found.append(dict(row))
    return found


def main(argv=None):
    parser = argparse.ArgumentParser(prog="python -m app.soc.rawlog")
    parser.add_argument("directory", type=Path, help="AIT-LDS russellmitchell 폴더")
    parser.add_argument("--db", type=Path, default=None, help="원본 로그 색인 파일")
    args = parser.parse_args(argv)
    db_path = args.db or store.default_path().with_name("raw.db")
    try:
        approved = json.loads(APPROVED_FILES.read_text("utf-8"))
        summary = build(args.directory, db_path, approved)
    except (store.StoreError, OSError) as error:
        print(f"불러오지 못했습니다: {error}", file=sys.stderr)
        return 1
    print(f"원본 로그 {summary['files']}개 파일, {summary['lines']:,}줄을 읽기 전용으로 색인했습니다 · {db_path}")
    print(f"이용 조건: {approved['license']} · 저장소에 넣거나 외부로 보내지 마십시오.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
