"""SQLite storage and the analyst actions that change it.

Source records and the analyst's history are append-only (enforced by
triggers). Every write carries the incident revision it was based on.
"""

from contextlib import contextmanager
import json
import os
from pathlib import Path
import sqlite3
import sys
import time

from app.soc import rules

SCHEMA_VERSION = 3
LINK_WINDOW = 24 * 3600
NEARBY = rules.MARGIN

_SCHEMA = """
CREATE TABLE source_file (id INTEGER PRIMARY KEY, sha256 TEXT NOT NULL, name TEXT NOT NULL,
  origin TEXT NOT NULL, license TEXT NOT NULL, loaded_at REAL NOT NULL, gap_seconds INTEGER NOT NULL);
CREATE TABLE incident (id INTEGER PRIMARY KEY, server TEXT NOT NULL, begin REAL NOT NULL, end REAL NOT NULL,
  alerts INTEGER NOT NULL, copies INTEGER NOT NULL, max_level INTEGER NOT NULL, copy_max_level INTEGER,
  state TEXT NOT NULL DEFAULT 'new', revision INTEGER NOT NULL DEFAULT 0,
  lead_id INTEGER REFERENCES incident(id));
CREATE TABLE alert (id INTEGER PRIMARY KEY, source_file INTEGER NOT NULL REFERENCES source_file(id),
  line_no INTEGER NOT NULL, incident INTEGER NOT NULL REFERENCES incident(id), ts REAL NOT NULL,
  server TEXT NOT NULL, src_ip TEXT, src_account TEXT, dst_account TEXT, rule_id TEXT NOT NULL,
  rule_text TEXT NOT NULL, level INTEGER NOT NULL, location TEXT NOT NULL, raw TEXT NOT NULL,
  copy_of INTEGER REFERENCES alert(id), copy_basis TEXT, UNIQUE (source_file, line_no));
CREATE INDEX alert_incident ON alert(incident, ts);
CREATE INDEX alert_source ON alert(src_ip, ts);
CREATE INDEX alert_copy ON alert(copy_of);
CREATE TABLE asset (ip TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, shared INTEGER, basis TEXT NOT NULL,
  zone TEXT, kind TEXT);
CREATE TABLE answer (id INTEGER PRIMARY KEY, incident INTEGER NOT NULL REFERENCES incident(id),
  question TEXT NOT NULL, result TEXT NOT NULL, observation TEXT NOT NULL, note TEXT NOT NULL,
  source_ref TEXT NOT NULL, checked_from REAL, checked_to REAL, alerts TEXT NOT NULL, assets TEXT NOT NULL,
  at REAL NOT NULL, raw_lines TEXT NOT NULL DEFAULT '[]', lookups TEXT NOT NULL DEFAULT '[]', revision INTEGER);
CREATE TABLE link_review (id INTEGER PRIMARY KEY, incident INTEGER NOT NULL REFERENCES incident(id),
  other INTEGER NOT NULL REFERENCES incident(id), verdict TEXT NOT NULL, facts TEXT NOT NULL,
  note TEXT NOT NULL, at REAL NOT NULL, revision INTEGER);
CREATE TABLE decision (id INTEGER PRIMARY KEY, incident INTEGER NOT NULL REFERENCES incident(id),
  kind TEXT NOT NULL, reason TEXT NOT NULL, next_steps TEXT NOT NULL, snapshot TEXT NOT NULL, at REAL NOT NULL);
"""
# Added in version 2. Also run, unchanged, when an older store is upgraded.
_SCHEMA_2 = """
CREATE TABLE lookup (id INTEGER PRIMARY KEY, incident INTEGER REFERENCES incident(id), server TEXT NOT NULL,
  log TEXT NOT NULL, begin REAL NOT NULL, end REAL NOT NULL, text TEXT NOT NULL, offset INTEGER NOT NULL,
  status TEXT NOT NULL, total INTEGER NOT NULL, shown INTEGER NOT NULL, at REAL NOT NULL);
CREATE INDEX lookup_incident ON lookup(incident);
CREATE INDEX alert_text ON alert(json_extract(raw, '$.full_log'));
"""
# Added in version 3: the incident revision each answer and link review was written at, so that
# their order does not depend on the clock. Rows kept from older stores have none (NULL).
_REVISION = ("answer", "link_review")
_APPEND_ONLY = ("source_file", "alert", "answer", "link_review", "decision", "lookup")


class StoreError(Exception):
    """A refusal the analyst can act on."""

    def __init__(self, message, code="REFUSED", reasons=()):
        super().__init__(message)
        self.code = code
        self.reasons = list(reasons)


def default_path():
    if sys.platform == "darwin":
        base = Path.home() / "Library/Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local/share")
    return base / "security-log-workbench/soc.db"


def _connect(path):
    connection = sqlite3.connect(f"{Path(path).absolute().as_uri()}?mode=rw", uri=True,
                                 isolation_level=None, timeout=5)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


@contextmanager
def opened(path, write=False, raw=None):
    try:
        connection = _connect(path)
    except sqlite3.OperationalError:
        raise StoreError("저장소가 없습니다. 먼저 python -m app.soc.load로 경보를 불러오십시오.",
                         "NO_STORE") from None
    try:
        if connection.execute("PRAGMA user_version").fetchone()[0] != SCHEMA_VERSION:
            raise StoreError("저장소 형식이 이 버전과 다릅니다.", "NO_STORE")
        if raw is not None and Path(raw).exists():  # read-only, for totals across both files
            try:
                connection.execute("ATTACH ? AS rawlog", (f"{Path(raw).absolute().as_uri()}?mode=ro",))
            except sqlite3.Error:
                pass  # the lookup itself opens the file again and records "failed"
        connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        yield connection
        connection.execute("COMMIT")
    except BaseException:
        if connection.in_transaction:
            connection.execute("ROLLBACK")
        raise
    finally:
        connection.close()


def _protect(connection, tables):
    for table in tables:
        for action in ("UPDATE", "DELETE"):
            connection.execute(f"CREATE TRIGGER {table}_{action.lower()} BEFORE {action} ON {table} "
                               "BEGIN SELECT RAISE(ABORT, 'append-only'); END")


def _insert_assets(connection, assets):
    for item in (assets or {}).get("assets", ()):
        connection.execute("INSERT INTO asset (ip, name, role, shared, basis, zone, kind) VALUES (?,?,?,?,?,?,?)",
                           (item["ip"], item["name"], item["role"], item["shared"], assets["basis"],
                            item.get("zone"), item.get("kind")))


def upgrade(path, assets_for):
    """Bring a version 1 or 2 store to the current version. A full copy is kept beside it first."""
    path = Path(path)
    try:
        connection = _connect(path)
    except sqlite3.OperationalError:
        return None
    try:
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        if version not in (1, 2):
            return None
        backup = path.with_name(path.name + f".v{version}")
        if backup.exists():  # left by an earlier attempt; never overwritten
            raise StoreError(f"이전 형식 전환 시도의 백업 {backup}이 이미 있습니다. 저장소는 바뀌지 않았습니다. "
                             "백업을 확인해 다른 곳으로 옮긴 뒤 다시 실행하십시오.")
        with new_file(backup) as copy:
            connection.backup(copy)
        connection.execute("BEGIN IMMEDIATE")
        try:
            if version == 1:
                for statement in ("ALTER TABLE asset ADD COLUMN zone TEXT", "ALTER TABLE asset ADD COLUMN kind TEXT",
                                  "ALTER TABLE answer ADD COLUMN raw_lines TEXT NOT NULL DEFAULT '[]'",
                                  "ALTER TABLE answer ADD COLUMN lookups TEXT NOT NULL DEFAULT '[]'",
                                  *filter(str.strip, _SCHEMA_2.split(";"))):
                    connection.execute(statement)
                _protect(connection, ("lookup",))
                assets = assets_for(connection.execute("SELECT sha256 FROM source_file").fetchone()[0])
                if assets:
                    connection.execute("DELETE FROM asset")
                    _insert_assets(connection, assets)
            for table in _REVISION:
                if "revision" not in {r[1] for r in connection.execute(f"PRAGMA table_info({table})")}:
                    connection.execute(f"ALTER TABLE {table} ADD COLUMN revision INTEGER")
            connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
            connection.execute("COMMIT")
        except BaseException:
            connection.execute("ROLLBACK")
            raise
        return backup
    finally:
        connection.close()


@contextmanager
def new_file(path):
    """A connection to a file that did not exist. Nothing is ever overwritten."""
    path = Path(path)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        # O_EXCL: never overwrite an existing investigation.
        os.close(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
    except FileExistsError:
        raise StoreError("이미 저장소가 있습니다. 조사 기록을 덮어쓰지 않습니다. "
                         "다른 --db 경로를 쓰거나 기존 파일을 직접 옮기십시오.") from None
    try:
        connection = _connect(path)
        try:
            yield connection
        finally:
            connection.close()
    except BaseException:
        path.unlink(missing_ok=True)  # only the file this call created
        raise


def create(path, sha256, dataset, alerts, incidents, assets, gap):
    with new_file(path) as connection:
        connection.executescript(_SCHEMA + _SCHEMA_2)
        _protect(connection, _APPEND_ONLY)
        connection.execute("BEGIN")
        connection.execute("PRAGMA defer_foreign_keys = ON")
        connection.execute("INSERT INTO source_file VALUES (1,?,?,?,?,?,?)",
                           (sha256, dataset.name, dataset.origin, dataset.license, time.time(), gap))
        copies = {}
        for a in alerts:
            if a["copy_of"] is not None:
                copies.setdefault(a["copy_of"], []).append(a)
        for number, group in enumerate(incidents, 1):
            own = [c for a in group for c in copies.get(a["line_no"], ())]
            connection.execute(
                "INSERT INTO incident (id, server, begin, end, alerts, copies, max_level, copy_max_level) "
                "VALUES (?,?,?,?,?,?,?,?)",
                (number, group[0]["server"], group[0]["ts"], group[-1]["ts"], len(group), len(own),
                 max(a["level"] for a in group), max((c["level"] for c in own), default=None)))
            # One source file per store, so the line number is the alert id.
            connection.executemany(
                "INSERT INTO alert VALUES (:line_no, 1, :line_no, :incident, :ts, :server, :src_ip, "
                ":src_account, :dst_account, :rule_id, :rule_text, :level, :location, :raw, "
                ":copy_of, :copy_basis)",
                [{**a, "incident": number} for a in group + own])
        _insert_assets(connection, assets)
        connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
        connection.execute("COMMIT")


# --- reading -------------------------------------------------------------

def _rows(db, sql, *args):
    return [dict(r) for r in db.execute(sql, args)]


def overview(db):
    source = _rows(db, "SELECT sha256, name, origin, license, gap_seconds FROM source_file")[0]
    counts = db.execute("SELECT count(*), count(copy_of) FROM alert").fetchone()
    period = list(db.execute("SELECT min(ts), max(ts) FROM alert").fetchone())
    return {"source": source, "period": period, "raw": counts[0], "copies": counts[1], "analyzed": counts[0] - counts[1],
            "states": {r["state"]: r["n"] for r in _rows(
                db, "SELECT state, count(*) n FROM incident WHERE lead_id IS NULL GROUP BY state")},
            "servers": _rows(db, "SELECT DISTINCT i.server ip, a.name, a.role FROM incident i "
                                 "LEFT JOIN asset a ON a.ip = i.server ORDER BY a.name IS NULL, a.name, i.server")}


def alert_counts(db, *, server=None, begin=None, end=None):
    """Raw records and estimated copies inside the chosen range."""
    raw, copies = db.execute(
        "SELECT count(*), count(copy_of) FROM alert WHERE (?1 IS NULL OR server = ?1) "
        "AND (?2 IS NULL OR ts >= ?2) AND (?3 IS NULL OR ts <= ?3)", (server, begin, end)).fetchone()
    return {"raw": raw, "copies": copies, "analyzed": raw - copies}


_SORTS = {"priority": "i.begin", "level": "i.max_level DESC, coalesce(i.copy_max_level, 0) DESC, i.begin",
          "time": "i.begin", "recent": "i.begin DESC", "alerts": "i.alerts DESC, i.begin"}


def _like(text):
    return "%" + text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def queue(db, reasons, *, state=None, server=None, reason=None, level=0, begin=None, end=None, text="",
          sort="priority", offset=0, limit=50):
    where, args = ["i.lead_id IS NULL"], []
    for column, value in (("state", state), ("server", server)):
        if value:
            where.append(f"i.{column} = ?")
            args.append(value)
    family = "SELECT 1 FROM incident m WHERE (m.id = i.id OR m.lead_id = i.id)"
    for condition, value in (("m.max_level >= ?", level or None), ("m.end >= ?", begin), ("m.begin <= ?", end)):
        if value is not None:
            where.append(f"EXISTS ({family} AND {condition})")
            args.append(value)
    if text.startswith("#") and text[1:].isdecimal():
        where.append(f"EXISTS ({family} AND m.id = ?)")
        args.append(min(int(text[1:]), 2**53))
    elif text:
        columns = ("x.rule_text", "x.rule_id", "x.src_ip", "x.server", "x.src_account", "x.dst_account", "n.name")
        where.append("i.id IN (SELECT coalesce(m.lead_id, m.id) FROM alert x JOIN incident m ON m.id = x.incident "
                     "LEFT JOIN asset n ON n.ip IN (x.server, x.src_ip) WHERE "
                     + " OR ".join(f"{c} LIKE ? ESCAPE '\\'" for c in columns) + ")")
        args += [_like(text)] * len(columns)
    found = _rows(db, "SELECT i.*, a.name server_name, a.role server_role, "
                      "(SELECT count(*) FROM incident m WHERE m.lead_id = i.id) linked, "
                      "(SELECT kind FROM decision d WHERE d.incident = i.id ORDER BY d.id DESC LIMIT 1) decision "
                      f"FROM incident i LEFT JOIN asset a ON a.ip = i.server WHERE {' AND '.join(where)} "
                      f"ORDER BY {_SORTS[sort]}, i.id", *args)
    for item in found:
        item["reasons"] = reasons.get(item["id"], [])
    if reason:
        found = [i for i in found if any(r["key"] == reason for r in i["reasons"])]
    if sort == "priority":  # more independent reasons first; the count itself is shown
        found.sort(key=lambda i: (-len(i["reasons"]), -i["max_level"], i["begin"], i["id"]))
    items = found[offset:offset + limit]
    for item in items:
        item["rules"] = _top_rules(db, item["id"])
        if item["linked"]:  # totals of the whole investigation, not only its first incident
            item.update(_rows(db, "SELECT min(begin) begin, max(end) end, sum(alerts) alerts, sum(copies) copies, "
                                  "max(max_level) max_level, max(copy_max_level) copy_max_level FROM incident "
                                  "WHERE id = ? OR lead_id = ?", item["id"], item["id"])[0])
    return {"total": len(found), "items": items}


def _top_rules(db, incident, limit=3):
    return _rows(db, "SELECT rule_text text, level, count(*) n FROM alert WHERE incident = ? AND copy_of IS NULL "
                     "GROUP BY rule_id, rule_text, level ORDER BY level DESC, n DESC LIMIT ?", incident, limit)


def _incident(db, number):
    row = db.execute("SELECT * FROM incident WHERE id = ?", (number,)).fetchone()
    if row is None:
        raise StoreError("그런 사건이 없습니다.", "NOT_FOUND")
    return dict(row)


def _members(db, lead):
    return _rows(db, "SELECT * FROM incident WHERE id = ? OR lead_id = ? ORDER BY begin, id", lead, lead)


def _marks(values):
    return ",".join("?" * len(values))


def _identity(db, numbers):
    """Source addresses and accounts recorded in these incidents."""
    marks = _marks(numbers)
    sources = {r[0] for r in db.execute(
        f"SELECT DISTINCT src_ip FROM alert WHERE incident IN ({marks}) AND src_ip IS NOT NULL", numbers)}
    accounts = {r[0] for r in db.execute(
        f"SELECT src_account FROM alert WHERE incident IN ({marks}) UNION "
        f"SELECT dst_account FROM alert WHERE incident IN ({marks})", numbers * 2) if r[0]}
    return sources, accounts


def _link_facts(db, group, other):
    """Recorded facts two incidents share. Time alone is never a fact."""
    if abs(_gap(group, other)) > LINK_WINDOW:
        return []
    facts = []
    if other["server"] in {m["server"] for m in group}:
        facts.append({"kind": "server", "value": other["server"]})
    sources, accounts = _identity(db, [m["id"] for m in group])
    other_sources, other_accounts = _identity(db, [other["id"]])
    facts += [{"kind": "source", "value": v} for v in sorted(sources & other_sources)[:5]]
    facts += [{"kind": "account", "value": v} for v in sorted(accounts & other_accounts)[:5]]
    return facts


def _gap(group, other):
    """Seconds from the group to the other incident; negative if it came before."""
    begin, end = min(m["begin"] for m in group), max(m["end"] for m in group)
    if other["begin"] > end:
        return other["begin"] - end
    return other["end"] - begin if other["end"] < begin else 0


def _latest_reviews(db, lead):
    return {r["other"]: r for r in _rows(db, "SELECT * FROM link_review WHERE incident = ? ORDER BY id", lead)}


def _candidates(db, group):
    lead = group[0]["lead_id"] or group[0]["id"]
    begin, end = min(m["begin"] for m in group), max(m["end"] for m in group)
    servers = sorted({m["server"] for m in group})
    reviewed = _latest_reviews(db, lead)
    found = _rows(db, f"SELECT i.*, (SELECT count(*) FROM incident m WHERE m.lead_id = i.id) linked FROM incident i "
                      f"WHERE i.lead_id IS NULL AND i.id != ? AND i.server IN ({_marks(servers)}) "
                      "AND i.begin <= ? AND i.end >= ?", lead, *servers, end + LINK_WINDOW, begin - LINK_WINDOW)
    for item in found:
        item["gap"] = _gap(group, item)
        item["facts"] = _link_facts(db, group, item)
        item["rules"] = _top_rules(db, item["id"])
        verdict = reviewed.get(item["id"])
        item["unrelated"] = verdict["note"] if verdict and verdict["verdict"] == "unrelated" else None
    return sorted(found, key=lambda i: (abs(i["gap"]), i["id"]))


def _answers(db, lead):
    latest = {}
    for row in _rows(db, "SELECT * FROM answer WHERE incident = ? ORDER BY id", lead):
        for column in ("alerts", "assets", "raw_lines", "lookups"):
            row[column] = json.loads(row[column])
        latest[row["question"]] = row
    return latest


def _evaluate(db, group, answers):
    numbers = [m["id"] for m in group]
    used = {i for a in answers.values() for i in a["alerts"]}
    present = {r[0] for r in db.execute(
        f"SELECT id FROM alert WHERE id IN ({_marks(used)}) AND incident IN ({_marks(numbers)})",
        [*used, *numbers])}
    nearby = [c["id"] for c in _candidates(db, group) if abs(c["gap"]) <= NEARBY and c["unrelated"] is None]
    # Revisions only grow, and every row with one was written after every row kept without one.
    count, last = db.execute("SELECT count(*), max(revision) FROM link_review WHERE incident = ? "
                             "AND verdict IN ('linked', 'undone')", (group[0]["lead_id"] or group[0]["id"],)).fetchone()
    regrouped = None if not count else -1 if last is None else last
    unlooked = {q: s for q, a in answers.items() if (s := _unlooked_servers(db, group, a))}
    return rules.evaluate(answers, begin=min(m["begin"] for m in group), end=max(m["end"] for m in group),
                          alert_ids=present, nearby=nearby, regrouped=regrouped, unlooked=unlooked)


def detail(db, number):
    lead = _incident(db, number)
    if lead["lead_id"]:
        return {"moved_to": lead["lead_id"]}
    group = _members(db, number)
    numbers = [m["id"] for m in group]
    marks = _marks(numbers)
    begin, end = min(m["begin"] for m in group), max(m["end"] for m in group)
    answers = _answers(db, number)
    sources = _rows(db, f"SELECT src_ip ip, count(*) n, min(ts) first, max(ts) last, group_concat(DISTINCT server) servers "
                        f"FROM alert WHERE incident IN ({marks}) AND copy_of IS NULL GROUP BY src_ip ORDER BY n DESC", *numbers)
    known = [s["ip"] for s in sources if s["ip"]]
    elsewhere = _rows(db, "SELECT incident, server, src_ip, count(*) n, min(ts) first, max(ts) last FROM alert "
                          f"WHERE copy_of IS NULL AND src_ip IN ({_marks(known)}) AND server NOT IN "
                          f"({_marks({m['server'] for m in group})}) AND ts BETWEEN ? AND ? "
                          "GROUP BY incident, src_ip ORDER BY n DESC LIMIT 40",
                      *known, *sorted({m["server"] for m in group}), begin - NEARBY, end + NEARBY)
    candidates = _candidates(db, group)
    return {
        "incident": lead, "members": group, "begin": begin, "end": end,
        "activities": _rows(db, "SELECT incident, rule_id, rule_text, level, location, count(*) n, min(ts) first, "
                                f"max(ts) last, min(id) sample FROM alert WHERE incident IN ({marks}) AND copy_of IS NULL "
                                "GROUP BY incident, rule_id, rule_text, level, location ORDER BY first, level DESC", *numbers),
        "histogram": _histogram(db, numbers, begin, end),
        "sources": sources, "elsewhere": elsewhere,
        "assets": {a["ip"]: {**a, "shared": None if a["shared"] is None else bool(a["shared"])}
                   for a in _rows(db, "SELECT * FROM asset")},
        "files": _rows(db, "SELECT server, location, count(*) n, min(ts) first, max(ts) last FROM alert WHERE server IN "
                           f"({_marks({m['server'] for m in group})}) AND ts BETWEEN ? AND ? GROUP BY server, location "
                           "ORDER BY server, location", *sorted({m["server"] for m in group}), begin, end),
        "candidates": candidates,
        "answers": answers, "evaluation": _evaluate(db, group, answers),
        "links": _rows(db, "SELECT * FROM link_review WHERE incident = ? ORDER BY id", number),
        "decisions": [{**d, "snapshot": json.loads(d["snapshot"])} for d in _rows(
            db, "SELECT id, kind, reason, next_steps, snapshot, at FROM decision WHERE incident = ? ORDER BY id", number)],
        "lookups": _rows(db, f"SELECT * FROM lookup WHERE incident IN ({marks}) ORDER BY id", *numbers),
        "answer_history": _rows(db, "SELECT question, result, observation, note, at FROM answer WHERE incident = ? ORDER BY id", number),
    }


def _histogram(db, numbers, begin, end, bins=72):
    width = max((end - begin) / bins, 1)
    rows = db.execute(f"SELECT ts, level FROM alert WHERE incident IN ({_marks(numbers)}) AND copy_of IS NULL", numbers)
    low, high = [0] * bins, [0] * bins
    for ts, level in rows:
        (high if level >= 7 else low)[min(int((ts - begin) / width), bins - 1)] += 1
    return {"width": width, "low": low, "high": high}


def alerts(db, number, *, rule=None, text=None, location=None, member=None, offset=0, limit=50):
    numbers = [m["id"] for m in _members(db, _incident(db, number)["id"])]
    where, args = [f"incident IN ({_marks(numbers)})", "copy_of IS NULL"], list(numbers)
    for column, value in (("rule_id", rule), ("rule_text", text), ("location", location), ("incident", member)):
        if value is not None:
            where.append(f"{column} = ?")
            args.append(value)
    clause = " AND ".join(where)
    return {"total": db.execute(f"SELECT count(*) FROM alert WHERE {clause}", args).fetchone()[0],
            "items": _rows(db, "SELECT id, line_no, ts, server, src_ip, src_account, dst_account, rule_id, rule_text, "
                               f"level, location FROM alert WHERE {clause} ORDER BY ts, id LIMIT ? OFFSET ?",
                           *args, limit, offset)}


def alert(db, number):
    found = _rows(db, "SELECT a.*, s.sha256, s.name source_name FROM alert a JOIN source_file s ON s.id = a.source_file "
                      "WHERE a.id = ?", number)
    if not found:
        raise StoreError("그런 경보가 없습니다.", "NOT_FOUND")
    item = found[0]
    item["copies"] = _rows(db, "SELECT line_no, location, rule_id, rule_text, level, copy_basis FROM alert "
                               "WHERE copy_of = ? ORDER BY id", number)
    parsed = json.loads(item["raw"])
    item["full_log"] = parsed.get("full_log")
    item["groups"] = [g for g in parsed["rule"].get("groups") or [] if type(g) is str]
    return item


# --- analyst actions ------------------------------------------------------

def _editable(db, number, revision):
    incident = _incident(db, number)
    if incident["lead_id"]:
        raise StoreError(f"사건 #{incident['lead_id']}에 연결된 사건입니다. 그 사건에서 작업하십시오.")
    if incident["revision"] != revision:
        raise StoreError("다른 곳에서 이 사건이 먼저 바뀌었습니다. 새로 불러온 뒤 다시 시도하십시오.", "STALE")
    return incident


def _require_open(incident):
    if incident["state"] in ("closed", "handed_off"):
        raise StoreError("판단이 끝난 사건입니다. 바꾸려면 먼저 '재조사'로 다시 여십시오.")


def _touch(db, number, state="investigating"):
    db.execute("UPDATE incident SET revision = revision + 1, state = ? WHERE id = ?", (state, number))


def record_lookup(db, incident, result):
    """Keep what was asked and what came back, including failures."""
    if incident is not None:
        incident = _incident(db, incident)["lead_id"] or incident
    return db.execute(
        "INSERT INTO lookup (incident, server, log, begin, end, text, offset, status, total, shown, at) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        (incident, result["server"], result["log"], result["begin"], result["end"], result["text"], result["offset"],
         result["status"], result["total"], len(result["rows"]), time.time())).lastrowid


def _verified_span(db, group, ids, question):
    """The longest unbroken time range of one log that this system really looked up."""
    numbers = [m["id"] for m in group]
    found = _rows(db, f"SELECT * FROM lookup WHERE id IN ({_marks(ids)}) AND incident IN ({_marks(numbers)})",
                  *ids, *numbers)
    if len(found) != len(ids):
        raise StoreError("이 사건에서 실행하지 않은 조회는 근거로 쓸 수 없습니다.")
    unusable = [r for r in found if r["status"] not in ("found", "none")]
    if unusable:
        raise StoreError("끝까지 조회되지 않은 기록은 '원본 로그 확인'의 근거가 될 수 없습니다.")
    if question == "Q3":  # "any other activity on this server" needs that server, unfiltered
        if any(r["text"] for r in found):
            raise StoreError("Q3은 글자로 거른 조회로 확인할 수 없습니다. 찾을 글자 없이 조회한 기록을 고르십시오.")
        if not {r["server"] for r in found} <= {m["server"] for m in group}:
            raise StoreError("Q3의 근거는 이 사건의 서버를 조회한 기록이어야 합니다.")
    return max(_spans(found), key=lambda s: s[3] - s[2])


def _spans(lookups):
    """Unbroken [server, log, begin, end] ranges of the given lookups."""
    spans = []
    for row in sorted(lookups, key=lambda r: (r["server"], r["log"], r["begin"])):
        last = spans[-1] if spans else None
        # A lookup holds lines with begin <= time <= end, so only touching or overlapping ranges join.
        if last and last[:2] == [row["server"], row["log"]] and row["begin"] <= last[3]:
            last[3] = max(last[3], row["end"])
        else:
            spans.append([row["server"], row["log"], row["begin"], row["end"]])
    return spans


def _unlooked_servers(db, group, answer):
    """Q3 is about every server of the investigation: those no lookup covered with its hour around."""
    if answer["question"] != "Q3" or answer["observation"] != "raw_checked" or not answer["lookups"]:
        return []
    begin, end = min(m["begin"] for m in group) - rules.MARGIN, max(m["end"] for m in group) + rules.MARGIN
    rows = _rows(db, f"SELECT * FROM lookup WHERE id IN ({_marks(answer['lookups'])})", *answer["lookups"])
    covered = {s[0] for s in _spans(rows) if s[2] <= begin and s[3] >= end}
    return sorted({m["server"] for m in group} - covered)


def _check_raw_lines(db, group, answer):
    """A raw line is evidence only if a lookup made for this incident showed it."""
    numbers, servers = [m["id"] for m in group], {m["server"] for m in group}
    for line in answer["raw_lines"]:
        if answer["question"] == "Q3" and line["server"] not in servers:
            raise StoreError("Q3의 근거는 이 사건의 서버에 있는 원본 행이어야 합니다.")
        if line["ts"] is None or not db.execute(
                f"SELECT 1 FROM lookup WHERE incident IN ({_marks(numbers)}) AND server = ? AND log = ? "
                "AND status IN ('found', 'partial') AND begin <= ? AND end >= ?",
                [*numbers, line["server"], line["log"], line["ts"], line["ts"]]).fetchone():
            raise StoreError("이 사건에서 조회하지 않은 원본 행은 근거로 쓸 수 없습니다.")


def save_answer(db, number, revision, answer):
    _require_open(_editable(db, number, revision))
    group = _members(db, number)
    numbers = [m["id"] for m in group]
    ids = sorted(set(answer["alerts"]))
    found = db.execute(f"SELECT count(*) FROM alert WHERE id IN ({_marks(ids)}) AND incident IN ({_marks(numbers)}) "
                       "AND copy_of IS NULL", [*ids, *numbers]).fetchone()[0]
    if found != len(ids):
        raise StoreError("이 사건에 없는 경보는 근거로 쓸 수 없습니다.")
    _check_raw_lines(db, group, answer)
    sources, _ = _identity(db, numbers)
    usable = {r[0] for r in db.execute("SELECT ip FROM asset")} & (sources | {m["server"] for m in group})
    if not set(answer["assets"]) <= usable:
        raise StoreError("이 사건과 관련 없는 자산은 근거로 쓸 수 없습니다.")
    if answer["lookups"] and answer["observation"] == "raw_checked":
        server, log, *span = _verified_span(db, group, sorted(set(answer["lookups"])), answer["question"])
        answer = {**answer, "source_ref": f"{server} {log}", "checked_from": span[0], "checked_to": span[1]}
    elif answer["lookups"]:
        raise StoreError("조회 기록은 '원본 로그 확인'에만 붙일 수 있습니다.")
    problems = rules.answer_problems(answer, has_source_ip=bool(sources))
    if problems:
        raise StoreError("답을 저장할 수 없습니다.", reasons=problems)
    db.execute("INSERT INTO answer (incident, question, result, observation, note, source_ref, checked_from, "
               "checked_to, alerts, assets, at, raw_lines, lookups, revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
               (number, answer["question"], answer["result"], answer["observation"], answer["note"],
                answer["source_ref"], answer["checked_from"], answer["checked_to"], json.dumps(ids),
                json.dumps(sorted(set(answer["assets"]))), time.time(),
                json.dumps(answer["raw_lines"], ensure_ascii=False), json.dumps(sorted(set(answer["lookups"]))), revision))
    _touch(db, number)


def review_link(db, number, revision, other_id, verdict, note):
    _require_open(_editable(db, number, revision))
    if other_id == number:
        raise StoreError("자기 자신과는 연결할 수 없습니다.")
    other, group = _incident(db, other_id), _members(db, number)
    if verdict == "undone":
        if other["lead_id"] != number:
            raise StoreError("이 사건에 연결되어 있지 않습니다.")
        facts = []
        db.execute("UPDATE incident SET lead_id = NULL, revision = revision + 1 WHERE id = ?", (other_id,))
    else:
        if other["lead_id"]:
            raise StoreError(f"이미 사건 #{other['lead_id']}에 연결되어 있습니다.")
        facts = _link_facts(db, group, other)
        if not facts:
            raise StoreError("24시간 안에 서버·출발지·계정이 겹치는 기록이 없어 연결할 수 없습니다. "
                             "시간이 가깝다는 것만으로는 연결하지 않습니다.")
        if verdict == "linked":
            if other["state"] != "new" or len(_members(db, other_id)) > 1:
                raise StoreError("이미 조사했거나 다른 사건이 연결된 사건입니다. 그 사건에서 이 사건을 연결하십시오.")
            db.execute("UPDATE incident SET lead_id = ?, revision = revision + 1 WHERE id = ?", (number, other_id))
        elif not note:
            raise StoreError("관련 없다고 판단한 이유를 적어야 합니다.")
    db.execute("INSERT INTO link_review (incident, other, verdict, facts, note, at, revision) VALUES (?,?,?,?,?,?,?)",
               (number, other_id, verdict, json.dumps(facts), note, time.time(), revision))
    _touch(db, number)


def decide(db, number, revision, kind, reason, next_steps):
    incident = _editable(db, number, revision)
    group, answers = _members(db, number), _answers(db, number)
    evaluation = _evaluate(db, group, answers)
    if kind == "reopen":
        if incident["state"] not in ("closed", "handed_off"):
            raise StoreError("판단이 끝난 사건만 다시 열 수 있습니다.")
    else:
        _require_open(incident)
        blocked = evaluation["blocked"][kind]
        if blocked:
            raise StoreError(f"'{rules.DECISIONS[kind]}' 판단을 내릴 수 없습니다.", "BLOCKED", blocked)
    if not reason:
        raise StoreError("판단 이유를 적어야 합니다.")
    if kind in ("handoff", "compromise_suspected") and not next_steps:
        raise StoreError("다음 담당자가 할 일을 적어야 합니다.")
    unreviewed = [c["id"] for c in _candidates(db, group) if c["unrelated"] is None]
    snapshot = {"members": [m["id"] for m in group], "open_items": evaluation["open_items"],
                "answers": {q: a["id"] for q, a in answers.items()}, "unreviewed_candidates": unreviewed}
    db.execute("INSERT INTO decision (incident, kind, reason, next_steps, snapshot, at) VALUES (?,?,?,?,?,?)",
               (number, kind, reason, next_steps, json.dumps(snapshot, ensure_ascii=False), time.time()))
    _touch(db, number, rules.STATE_AFTER[kind])
