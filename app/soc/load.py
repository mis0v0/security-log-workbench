"""Load one approved Wazuh alert export into a new workbench database.

The adapter only translates fields. It never detects, drops or re-grades.
"""

import argparse
from collections import Counter, defaultdict, deque
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
from ipaddress import ip_address
import json
from pathlib import Path
import sys

from app.soc import store

MAX_FILE_BYTES = 256 * 1024 * 1024
MAX_LINE_BYTES = 256 * 1024
GAP_SECONDS = 30 * 60  # project setting, not a standard; see docs/soc/design.md


@dataclass(frozen=True)
class Dataset:
    name: str
    origin: str
    license: str
    assets: Path | None = None


# INSTALL_HOLD: the command line accepts approved public data only.
APPROVED = {
    "da4b882de7df765d4fbedd772a5bf892e7a440580d3654c585d6d124bfb94832": Dataset(
        "AIT Alert Data Set v1 · russellmitchell (Wazuh)",
        "https://doi.org/10.5281/zenodo.8263181 — Landauer, Skopik, Wurzenberger (AIT)",
        "CC BY 4.0",
        Path(__file__).with_name("assets") / "ait_ads_russellmitchell.json",
    ),
}


class LoadError(ValueError):
    pass


def _text(value, limit=512):
    if value is None:
        return None
    if type(value) is not str or len(value) > limit:
        raise ValueError("문자열 필드")
    return value


def _ip(value):
    return None if value is None else str(ip_address(_text(value)))


def _account(value):
    value = _text(value)
    return (value.strip("<>") or None) if value is not None else None


def parse_alert(line_no, line):
    item = json.loads(line)
    data = item.get("data") if isinstance(item.get("data"), dict) else {}
    rule = item["rule"]
    when = datetime.fromisoformat(item["@timestamp"].replace("Z", "+00:00"))
    if when.tzinfo is None:
        raise ValueError("시간대 없는 시각")
    if type(rule["level"]) is not int or not 0 <= rule["level"] <= 16:
        raise ValueError("규칙 등급")
    signature = data.get("alert") if isinstance(data.get("alert"), dict) else {}
    server = _ip(item["agent"]["ip"])
    location = _text(item["location"])
    if server is None or location is None:
        raise ValueError("서버 또는 로그 파일")
    return {
        "line_no": line_no, "raw": line, "ts": when.astimezone(timezone.utc).timestamp(),
        "server": server, "src_ip": _ip(data.get("srcip") or data.get("src_ip")),
        "src_account": _account(data.get("srcuser")),
        "dst_account": _account(data.get("dstuser")),
        "rule_id": _text(rule["id"]), "rule_text": _text(rule["description"], 2048),
        "level": rule["level"], "location": location,
        "copy_of": None, "copy_basis": None,
        # Used only to recognise copies, not stored as columns.
        "_log": item.get("full_log"),
        "_sid": str(signature.get("signature_id") or "".join(str(data.get("id") or "").split(":")[1:2])),
        "_dst": data.get("dest_ip") or str(data.get("dstip") or "").rsplit(":", 1)[0],
    }


def mark_copies(alerts):
    """Point a record that was collected twice at its first-class record.

    Repeats inside one file stay separate: they may be separate events.
    """
    eve = defaultdict(deque)
    for a in alerts:
        if a["location"].endswith("eve.json") and a["_sid"]:  # without a signature nothing can be matched
            eve[a["server"], int(a["ts"]), a["_sid"], a["src_ip"], a["_dst"]].append(a)
    for a in alerts:
        if a["location"].endswith("fast.log"):
            match = eve.get((a["server"], int(a["ts"]), a["_sid"], a["src_ip"], a["_dst"]))
            if match:
                a["copy_of"] = match.popleft()["line_no"]
                a["copy_basis"] = "Suricata가 같은 탐지를 fast.log와 eve.json에 함께 기록"
    same = defaultdict(lambda: defaultdict(list))
    for a in alerts:
        if a["copy_of"] is None and type(a["_log"]) is str:
            same[a["server"], int(a["ts"]), a["_log"]][a["location"]].append(a)
    for files in same.values():
        keep = min(files, key=lambda name: (-len(files[name]), name))
        for name, items in files.items():
            if name != keep:
                for a, original in zip(items, files[keep]):
                    a["copy_of"] = original["line_no"]
                    a["copy_basis"] = "서버·시각·원문이 같고 로그 파일만 다름"


def group_incidents(alerts, gap=GAP_SECONDS):
    """Same server, no silence longer than the gap. Nothing else is inferred."""
    current, incidents = {}, []
    for a in sorted((a for a in alerts if a["copy_of"] is None),
                    key=lambda a: (a["ts"], a["line_no"])):
        group = current.get(a["server"])
        if group is None or a["ts"] - group[-1]["ts"] > gap:
            group = current[a["server"]] = []
            incidents.append(group)
        group.append(a)
    return incidents


def load_alerts(path, db_path, dataset):
    raw = Path(path).read_bytes()
    if len(raw) > MAX_FILE_BYTES:
        raise LoadError("경보 파일이 허용 크기를 넘습니다.")
    alerts, broken = [], []
    for line_no, line in enumerate(raw.split(b"\n"), 1):
        if not line.strip():
            continue
        try:
            if len(line) > MAX_LINE_BYTES:
                raise ValueError("줄 길이")
            alerts.append(parse_alert(line_no, line.decode("utf-8").rstrip("\r")))
        except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
            broken.append(line_no)
    if broken:
        shown = ", ".join(map(str, broken[:20]))
        raise LoadError(f"읽을 수 없는 행 {len(broken)}개(행 번호: {shown}). "
                        "일부만 저장하지 않고 중단했습니다.")
    if not alerts:
        raise LoadError("경보가 없습니다.")
    mark_copies(alerts)
    incidents = group_incidents(alerts)
    assets = json.loads(dataset.assets.read_text("utf-8")) if dataset.assets else None
    store.create(db_path, hashlib.sha256(raw).hexdigest(), dataset, alerts, incidents,
                 assets, GAP_SECONDS)
    return {"raw": len(alerts), "copies": sum(a["copy_of"] is not None for a in alerts),
            "analyzed": sum(a["copy_of"] is None for a in alerts),
            "incidents": len(incidents),
            "copy_basis": dict(Counter(a["copy_basis"] for a in alerts if a["copy_basis"]))}


def main(argv=None):
    parser = argparse.ArgumentParser(prog="python -m app.soc.load")
    parser.add_argument("alerts", type=Path)
    parser.add_argument("--db", type=Path, default=None)
    args = parser.parse_args(argv)
    db_path = args.db or store.default_path()
    try:
        with open(args.alerts, "rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if digest not in APPROVED:
            raise LoadError("승인된 공개 자료가 아닙니다. 이 단계에서는 AIT-ADS "
                            "russellmitchell 경보만 불러올 수 있습니다(INSTALL_HOLD).")
        result = load_alerts(args.alerts, db_path, APPROVED[digest])
    except (LoadError, store.StoreError, OSError) as error:
        print(f"불러오지 못했습니다: {error}", file=sys.stderr)
        return 1
    print(f"원본 경보 {result['raw']:,}건 = 분석 대상 {result['analyzed']:,}건 "
          f"+ 사본 추정 {result['copies']:,}건")
    for basis, count in result["copy_basis"].items():
        print(f"  사본 {count:,}건: {basis}")
    print(f"사건 {result['incidents']:,}개 · 저장 위치 {db_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
