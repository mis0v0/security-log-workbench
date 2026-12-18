"""SOC-0 근거 재현: AIT-ADS russellmitchell 경보의 독립 집계.

표준 라이브러리만 사용하고 제품 코드를 import하지 않는다. 출력은 집계값뿐이다.
사용법: python3 -I verify_ait_ads.py <russellmitchell_wazuh.json> <labels.csv> [<access.log.2>]
"""
import collections
import csv
import datetime as dt
import hashlib
import json
import sys

SHA256 = {
    "wazuh": "da4b882de7df765d4fbedd772a5bf892e7a440580d3654c585d6d124bfb94832",
    "labels": "633e09b42772eabbbe5b48598220860eead60b7352efb01973fc45a5034290c0",
    "access": "4d3d700f50c6dde5295ebc57a00701b7c3049812c6f6709b3f809e36be362153",
}
WEB_SERVER = "10.143.2.4"      # intranet_server
VPN_SERVER = "172.19.131.174"  # 데이터셋 servers.yaml의 vpn 호스트
WEBSHELL = "/wp-content/uploads/2022/01/ekmkimzkps-"


def load_checked(path, name):
    raw = open(path, "rb").read()
    if hashlib.sha256(raw).hexdigest() != SHA256[name]:
        sys.exit(f"SHA-256 불일치: {name}")
    return raw.decode("utf-8", "replace")


def data(a):
    return a["data"] if isinstance(a.get("data"), dict) else {}


def source_ip(a):
    return data(a).get("srcip") or data(a).get("src_ip")


def when(a):
    return dt.datetime.fromisoformat(a["@timestamp"].replace("Z", "+00:00")).timestamp()


def host(a):
    return a["agent"]["ip"]


def remove_copies(alerts):
    """같은 기록이 두 파일로 수집된 사본을 뺀다.

    (1) Suricata fast.log: 같은 호스트·같은 초의 eve.json 경보와 짝이 맞는 만큼 제외.
    (2) 원문(full_log)·호스트·초가 같고 파일만 다른 경보는 가장 많이 나온 파일의 것만 남김.
    같은 파일 안의 반복은 별개 기록일 수 있으므로 제거하지 않는다.
    """
    eve = collections.Counter(
        (host(a), a["@timestamp"][:19]) for a in alerts if a["location"].endswith("eve.json"))
    kept, fast_removed = [], 0
    for a in alerts:
        k = (host(a), a["@timestamp"][:19])
        if a["location"].endswith("fast.log") and eve[k] > 0:
            eve[k] -= 1
            fast_removed += 1
        else:
            kept.append(a)
    per = collections.defaultdict(collections.Counter)
    for a in kept:
        if "full_log" in a:
            per[host(a), a["@timestamp"][:19], a["full_log"]][a["location"]] += 1
    out, text_removed = [], 0
    for a in kept:
        c = per.get((host(a), a["@timestamp"][:19], a.get("full_log")))
        if c and a["location"] != min(c, key=lambda x: (-c[x], x)):
            text_removed += 1
        else:
            out.append(a)
    return out, fast_removed, text_removed


def group(alerts, key, gap):
    current, cases = {}, []
    for a in sorted(alerts, key=when):
        k = key(a)
        if k in current and when(a) - when(current[k][-1]) <= gap:
            current[k].append(a)
        else:
            current[k] = [a]
            cases.append(current[k])
    return cases


def main(argv):
    alerts = [json.loads(x) for x in load_checked(argv[1], "wazuh").splitlines() if x.strip()]
    phases = [(r["attack"], float(r["start"]), float(r["end"]))
              for r in csv.DictReader(load_checked(argv[2], "labels").splitlines())
              if r["scenario"] == "russellmitchell"]
    unique, fast, text = remove_copies(alerts)
    out = {"alerts": {"raw": len(alerts), "suricata_fast_copies": fast,
                      "same_text_other_file_copies": text, "unique": len(unique)}}

    out["phases"] = []
    for name, begin, end in phases:
        raw = [a for a in alerts if begin <= when(a) < end]
        uni = [a for a in unique if begin <= when(a) < end]
        out["phases"].append({
            "phase": name, "seconds": int(end - begin), "raw": len(raw), "unique": len(uni),
            "unique_on_web_server": sum(host(a) == WEB_SERVER for a in uni),
            "raw_level_7_up": sum(a["rule"]["level"] >= 7 for a in raw),
            "max_level_on_web_server": max(
                (a["rule"]["level"] for a in raw if host(a) == WEB_SERVER), default=None)})

    begin, end = phases[0][1], next(e for n, _, e in phases if n == "privilege_escalation")
    inside = lambda a: begin <= when(a) < end
    vpn = [a for a in unique if source_ip(a) == VPN_SERVER]
    out["vpn_source_unique"] = {"total": len(vpn), "inside_intrusion": sum(map(inside, vpn)),
                                "outside_intrusion": sum(not inside(a) for a in vpn)}

    su = [a for a in alerts if a["rule"]["id"] in {"5304", "5402"}]
    esc = next((b, e) for n, b, e in phases if n == "privilege_escalation")
    escalation = [a for a in alerts if host(a) == WEB_SERVER and esc[0] <= when(a) < esc[1]]
    out["privilege_escalation"] = {
        "alerts_on_web_server": len(escalation),
        "with_source_ip": sum(source_ip(a) is not None for a in escalation),
        "levels": sorted({a["rule"]["level"] for a in escalation}),
        "su_or_sudo_alerts_in_whole_file": len(su),
        "sudo_working_directory_is_upload_path": sum(
            "PWD=" in a.get("full_log", "") and "/wp-content/uploads/" in a["full_log"] for a in su)}
    first = next(a for a in sorted(su, key=when))
    for label, key in (("source_ip", lambda a: source_ip(a) or "none"), ("server", host)):
        rows = []
        for minutes in (15, 30, 40, 60, 120):
            cases = group(unique, key, minutes * 60)
            case = next(c for c in cases if any(a is first for a in c))
            rows.append({"gap_minutes": minutes, "cases": len(cases),
                         "escalation_case_alerts": len(case),
                         "web_scan_in_same_case": any(a["rule"]["id"] == "31101" and
                                                      host(a) == WEB_SERVER for a in case)})
        out["grouping_by_" + label] = rows

    if len(argv) > 3:
        lines = load_checked(argv[3], "access").splitlines()
        shell = [x for x in lines if WEBSHELL in x]
        alerted = collections.Counter(a.get("full_log") for a in alerts if host(a) == WEB_SERVER)
        stamp = lambda x: dt.datetime.strptime(
            x.split("[", 1)[1].split("]", 1)[0], "%d/%b/%Y:%H:%M:%S %z").timestamp()
        out["webshell_requests_in_raw_log"] = {
            "requests": len(shell),
            "status": dict(collections.Counter(x.split('"')[2].split()[0] for x in shell)),
            "with_matching_alert": sum(alerted[x] > 0 for x in shell),
            "other_lines_of_same_file_with_alert": sum(alerted[x] > 0 for x in lines if WEBSHELL not in x),
            "seconds_from_last_request_to_su": int(when(first) - stamp(shell[-1]))}
    print(json.dumps(out, ensure_ascii=False, indent=1))


main(sys.argv)
