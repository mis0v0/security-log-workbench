"""Read-only views over the alerts: relations, priority reasons and coverage.

Every edge, bar and reason is built from recorded alerts and can be traced back
to them. A relation says that records name two things together. It never says
who started a connection, that an attack moved, or that one thing caused another.
"""

from collections import Counter, defaultdict
from functools import lru_cache
from ipaddress import ip_address
import json
import re

from app.soc import rules, store

LEARNING = 24 * 3600   # no "first seen" reason while there is nothing to compare with
HIGH_LEVEL = 7         # project setting; Wazuh describes levels one by one, not in bands
SPREAD = 3             # servers naming the same source
PRIVILEGE_GROUPS = {"su", "sudo", "adduser"}
PUBLIC = "public"

REASONS = {
    "privilege": "권한이나 계정을 바꾼 기록",
    "high": f"등급 {HIGH_LEVEL} 이상 경보",
    "spread": f"같은 출발지가 서버 {SPREAD}대 이상에 기록",
    "new_rule": "이 서버에서 처음 나온 탐지",
}
RELATIONS = {
    "packet": "통신 패킷이 관측됨",
    "record": "서버 로그에 출발지로 기록됨",
    "account": "서버 로그에 계정이 기록됨",
    "switch": "계정 전환이 기록됨",
    "joined": "분석가가 함께 조사하기로 함",
    "candidate": "연결 후보",
}
LOG_GROUPS = (("auth", "인증", ("auth.log",)), ("audit", "감사", ("audit/",)),
              ("system", "시스템", ("syslog", "user.log", "messages", "kern.log", "daemon.log")),
              ("web", "웹", ("apache2/", "horde/")), ("mail", "메일", ("mail.", "exim4/")),
              ("vpn", "VPN 접속", ("openvpn.log",)), ("dns", "DNS", ("dnsmasq.log",)),
              ("ids", "침입 탐지", ("suricata/",)))

_SU = re.compile(r"\bsu\[\d+\]: (?:Successful su for |\+ \S+ )([^\s:]+):(\S+)\s*$")


def log_group(log):
    return next((key for key, _, prefixes in LOG_GROUPS if log.startswith(prefixes)), None)


def accounts(groups, full_log, source, target):
    """Wazuh splits "www-data:jhall" at the hyphen. Read that one line again from the log."""
    if "su" in groups and (m := _SU.search(full_log or "")):
        return m[1], m[2]
    return source, target


@lru_cache(maxsize=4)
def _facts(path, _identity):
    """Alerts never change after loading, so they are parsed once per store file."""
    facts = []
    with store.opened(path) as db:
        for row in db.execute("SELECT id, ts, incident, server, src_ip, src_account, dst_account, rule_id, rule_text, "
                              "level, location, raw FROM alert WHERE copy_of IS NULL ORDER BY ts, id"):
            item = json.loads(row["raw"])
            groups = item["rule"].get("groups")
            groups = frozenset(g for g in groups if type(g) is str) if isinstance(groups, list) else frozenset()
            data = item.get("data") if isinstance(item.get("data"), dict) else {}
            target = None
            if row["location"].endswith("eve.json"):
                try:
                    target = str(ip_address(data.get("dest_ip")))
                except ValueError:
                    pass
            who = accounts(groups, item.get("full_log"), row["src_account"], row["dst_account"])
            facts.append({**{k: row[k] for k in ("id", "ts", "incident", "server", "src_ip", "rule_id", "rule_text",
                                                 "level", "location")},
                          "groups": groups, "dest": target, "accounts": who})
    return facts


def facts(path):
    stat = path.stat()
    return _facts(path, (stat.st_dev, stat.st_ino))


def _assets(db):
    return {r["ip"]: dict(r) for r in db.execute("SELECT ip, name, role, shared, zone, kind FROM asset")}


def _leads(db):
    return {r[0]: r[1] or r[0] for r in db.execute("SELECT id, lead_id FROM incident")}


def _is_public(ip):
    return ip_address(ip).is_global


# --- relations ------------------------------------------------------------

def _place(ip, assets):
    """Node id for an address. One device may have several addresses."""
    if ip in assets:
        return "asset:" + assets[ip]["name"]
    return PUBLIC if _is_public(ip) else "ip:" + ip


def relations(fact, assets):
    """(kind, from, to) triples that this one alert records."""
    here = _place(fact["server"], assets)
    found = []
    source = _place(fact["src_ip"], assets) if fact["src_ip"] else None
    if fact["dest"]:
        target = _place(fact["dest"], assets)
        if source and source != target:
            found.append(("packet", source, target))
    elif source and source != here:
        found.append(("record", source, here))
    before, after = fact["accounts"]
    if fact["groups"] & PRIVILEGE_GROUPS and before and after:
        found += [("switch", "account:" + before, "account:" + after), ("account", "account:" + before, here),
                  ("account", "account:" + after, here)]
    else:
        found += [("account", "account:" + name, here) for name in {before, after} - {None}]
    return found


def _selected(path, db, incident, begin, end, server=None):
    chosen = facts(path)
    if incident is not None:
        numbers = {m["id"] for m in store._members(db, store._incident(db, incident)["id"])}
        chosen = [f for f in chosen if f["incident"] in numbers]
    return [f for f in chosen if (begin is None or f["ts"] >= begin) and (end is None or f["ts"] <= end)
            and (server is None or f["server"] == server)]


def graph(path, db, *, incident=None, begin=None, end=None, server=None):
    assets, leads = _assets(db), _leads(db)
    nodes, edges = {}, {}

    def node(key):
        if key not in nodes:
            kind, _, name = key.partition(":")
            listed = [a for a in assets.values() if kind == "asset" and a["name"] == name]
            nodes[key] = {
                "id": key, "label": name, "ips": sorted(a["ip"] for a in listed), "alerts": 0, "high": 0,
                "incidents": set(), "role": listed[0]["role"] if listed else None,
                "shared": any(a["shared"] for a in listed), "listed": bool(listed),
                "zone": listed[0]["zone"] if listed else "unlisted", "kind": (listed[0]["kind"] or "server") if listed else "unknown"}
            if kind == "account":
                nodes[key].update(zone="account", kind="account", role="계정", listed=True)
            elif kind == "ip":
                nodes[key].update(ips=[name], role="자산 목록에 없는 주소")
            elif key == PUBLIC:
                nodes[key].update(label="공인 IP", kind="cloud", zone="external", role="인터넷 주소 묶음", members=set())
        return nodes[key]

    chosen = _selected(path, db, incident, begin, end, server)
    for fact in chosen:
        # A sensor only watched the packet; the alert is counted on the watching server.
        here = node(_place(fact["server"], assets))
        here["alerts"] += 1
        here["high"] += fact["level"] >= HIGH_LEVEL
        here["incidents"].add(leads[fact["incident"]])
        for kind, a, b in relations(fact, assets):
            for key in (a, b):
                node(key)["incidents"].add(leads[fact["incident"]])
            low, high = sorted((a, b))
            edge = edges.setdefault((kind, low, high), {
                "kind": kind, "a": low, "b": high, "n": 0, "high": 0, "first": fact["ts"], "last": fact["ts"],
                "forward": 0, "incidents": set()})
            edge["n"] += 1
            edge["high"] += fact["level"] >= HIGH_LEVEL
            edge["forward"] += a == low
            edge["last"] = fact["ts"]
            edge["incidents"].add(leads[fact["incident"]])
        for ip in (fact["src_ip"], fact["dest"]):
            if ip and ip not in assets and _is_public(ip):
                node(PUBLIC)["members"].add(ip)
    if incident is None:
        for ip in assets:  # a listed asset without alerts is still shown, as such
            node(_place(ip, assets))
    for item in nodes.values():
        item["incidents"] = len(item["incidents"])
        if "members" in item:
            item["members"] = len(item["members"])
    for item in edges.values():
        item["incidents"] = len(item["incidents"])
    return {"nodes": sorted(nodes.values(), key=lambda n: n["id"]),
            "edges": sorted(edges.values(), key=lambda e: (e["kind"], e["a"], e["b"])), "alerts": len(chosen)}


def _sample(chosen, db, limit=8):
    """The alerts behind a relation, grouped by detection, with one example each."""
    leads = _leads(db)
    groups = {}
    for f in chosen:
        g = groups.setdefault((f["rule_id"], f["rule_text"], f["server"], f["location"]), {
            "rule_id": f["rule_id"], "rule_text": f["rule_text"], "server": f["server"], "location": f["location"],
            "level": f["level"], "n": 0, "first": f["ts"], "last": f["ts"], "sample": f["id"], "incidents": Counter()})
        g["n"] += 1
        g["last"] = f["ts"]
        g["incidents"][leads[f["incident"]]] += 1
    ordered = sorted(groups.values(), key=lambda g: (-g["level"], -g["n"]))
    incidents = Counter(leads[f["incident"]] for f in chosen)
    for g in ordered:
        g["incidents"] = len(g["incidents"])
    return {"total": len(chosen), "kinds": len(ordered), "detections": ordered[:limit],
            "incidents": [{"id": i, "n": n} for i, n in incidents.most_common(8)], "incident_count": len(incidents)}


def edge_evidence(path, db, kind, a, b, *, incident=None, begin=None, end=None, server=None):
    assets = _assets(db)
    low, high = sorted((a, b))
    chosen, forward = [], 0
    for f in _selected(path, db, incident, begin, end, server):
        for k, x, y in relations(f, assets):
            if k == kind and sorted((x, y)) == [low, high]:
                chosen.append(f)
                forward += x == a
                break
    return {**_sample(chosen, db), "a_to_b": forward, "b_to_a": len(chosen) - forward}


def node_evidence(path, db, key, *, incident=None, begin=None, end=None, server=None):
    assets = _assets(db)
    chosen, public, seen = [], Counter(), set()
    for f in _selected(path, db, incident, begin, end, server):
        touched = {_place(f["server"], assets)} | {k for _, x, y in relations(f, assets) for k in (x, y)}
        if key in touched:
            chosen.append(f)
            if key == PUBLIC:
                public.update(ip for ip in (f["src_ip"], f["dest"]) if ip and ip not in assets and _is_public(ip))
            seen.add(f["server"])
    return {**_sample(chosen, db), "addresses": [{"ip": ip, "n": n} for ip, n in public.most_common(8)],
            "servers": sorted(seen)}


# --- priority -------------------------------------------------------------

@lru_cache(maxsize=4)
def _reasons(path, identity):
    """Observable reasons to look first, per incident. A count of reasons, not a risk score."""
    with store.opened(path) as db:
        spans = {r["id"]: (r["begin"], r["end"], r["server"]) for r in db.execute("SELECT * FROM incident")}
        assets = _assets(db)
    everything = _facts(path, identity)
    start = everything[0]["ts"]
    found = defaultdict(dict)
    first, sightings = {}, defaultdict(list)
    for f in everything:
        first.setdefault((f["server"], f["rule_id"], f["rule_text"]), f["incident"])
        if f["src_ip"] and _place(f["src_ip"], assets) != _place(f["server"], assets):
            sightings[f["src_ip"]].append((f["ts"], f["server"], f["incident"]))
        mine = found[f["incident"]]
        if f["level"] >= HIGH_LEVEL:
            mine["high"] = mine.get("high", 0) + 1
        if f["groups"] & PRIVILEGE_GROUPS:
            names = mine.setdefault("privilege", [])
            change = " → ".join(n for n in f["accounts"] if n) or f["rule_text"]
            if change not in names:
                names.append(change)
    for (server, _, text), number in first.items():
        if spans[number][0] - start >= LEARNING:
            found[number].setdefault("new_rule", []).append(text)
    for source, seen in sightings.items():
        if len({s for _, s, _ in seen}) < SPREAD:
            continue
        for number in {i for _, _, i in seen}:
            begin, end, _ = spans[number]
            servers = {s for ts, s, _ in seen if begin - rules.MARGIN <= ts <= end + rules.MARGIN}
            if len(servers) >= SPREAD:
                found[number].setdefault("spread", []).append([source, len(servers)])
    return dict(found)


def reasons(path, db):
    """Reasons per leading incident, with the facts of every joined incident."""
    stat = path.stat()
    alone, assets = _reasons(path, (stat.st_dev, stat.st_ino)), _assets(db)
    joined = defaultdict(dict)
    for number, lead in _leads(db).items():
        for key, value in alone.get(number, {}).items():
            old = joined[lead].get(key)
            joined[lead][key] = value if old is None else old + value
    result = {}
    for lead, facts_ in joined.items():
        items = []
        for key in REASONS:
            if key not in facts_:
                continue
            value = facts_[key]
            if key == "high":
                detail = f"{value:,}건"
            elif key == "spread":
                source, count = max(value, key=lambda v: v[1])
                asset = assets.get(source)
                detail = f"{asset['name'] if asset else source}, {count}대" + (" (공유 주소)" if asset and asset["shared"] else "")
            else:
                detail = ", ".join(value[:2]) + (f" 외 {len(value) - 2}종" if len(value) > 2 else "")
            items.append({"key": key, "text": REASONS[key], "detail": detail})
        result[lead] = items
    return result


# --- overview -------------------------------------------------------------

def series(path, db, width=3600, server=None):
    """Counts over the whole recording, so a chosen time range keeps its surroundings."""
    chosen = facts(path)
    start = chosen[0]["ts"] // width * width
    count = int((chosen[-1]["ts"] - start) // width) + 1
    low, high = [0] * count, [0] * count
    for f in chosen:
        if server is not None and f["server"] != server:
            continue
        (high if f["level"] >= HIGH_LEVEL else low)[int((f["ts"] - start) // width)] += 1
    opened = [0] * count
    for (begin,) in db.execute("SELECT begin FROM incident WHERE ? IS NULL OR server = ?", (server, server)):
        opened[int((begin - start) // width)] += 1
    return {"start": start, "width": width, "low": low, "high": high, "incidents": opened}


def shape(path, db, numbers, bins=28):
    """Small per-incident activity shapes for the queue."""
    leads, wanted, times = _leads(db), set(numbers), defaultdict(list)
    for f in facts(path):
        if leads[f["incident"]] in wanted:
            times[leads[f["incident"]]].append(f["ts"])
    result = {}
    for number, values in times.items():
        width = max((values[-1] - values[0]) / bins, 1)
        row = [0] * bins
        for ts in values:
            row[min(int((ts - values[0]) / width), bins - 1)] += 1
        result[number] = row
    return result


def coverage(path, db, catalog):
    """Alerts, held raw lines and collection state for each server and log group."""
    assets = _assets(db)
    alerts = Counter((f["server"], log_group(f["location"].removeprefix("/var/log/"))) for f in facts(path))
    held, longest = Counter(), {}
    for h in (catalog or {}).get("held", ()):
        at = h["server"], log_group(h["log"])
        held[at] += h["lines"]
        longest[at] = max(longest.get(at, (0, "")), (h["lines"], h["log"]))
    collected = defaultdict(set)
    for server, logs in (catalog or {}).get("collected", {}).items():
        for log in logs:
            collected[server, log_group(log)].add(log)
    have = {(h["server"], h["log"]) for h in (catalog or {}).get("held", ())}
    rows = []
    for server in sorted({s for s, _ in alerts}, key=lambda s: (assets.get(s, {}).get("zone") or "~", s)):
        cells = {}
        for key, _, _ in LOG_GROUPS:
            at = (server, key)
            state = ("unknown" if catalog is None or server not in catalog["collected"] else
                     "not_collected" if not collected[at] and not held[at] else "not_held" if not held[at] else
                     "held" if all((server, log) in have for log in collected[at]) else "part")
            cells[key] = {"alerts": alerts[at], "lines": held[at], "state": state,
                          "log": longest[at][1] if at in longest else None}
        rows.append({"server": server, "name": assets.get(server, {}).get("name") or server, "cells": cells})
    return {"groups": [{"key": k, "text": t} for k, t, _ in LOG_GROUPS], "rows": rows}
