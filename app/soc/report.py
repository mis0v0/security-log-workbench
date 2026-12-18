"""Printable handoff report. Every value is escaped; no script is allowed."""

import base64
from datetime import datetime, timezone
import hashlib
from html import escape

from app.soc import rules
from app.soc.rawlog import STATUSES

RAW_LICENSE = "AIT Log Data Set V2.0 (CC BY-NC-SA 4.0)"

_STYLE = """
body{font:15px/1.6 -apple-system,"Apple SD Gothic Neo","Noto Sans KR",sans-serif;color:#1a2230;max-width:860px;margin:2rem auto;padding:0 1.2rem}
h1{font-size:1.5rem;margin:0}h2{font-size:1.08rem;margin:1.8rem 0 .5rem;border-bottom:1px solid #b8c1ce;padding-bottom:.25rem}
table{border-collapse:collapse;width:100%;font-size:.88rem}th,td{border:1px solid #cfd6e0;padding:.35rem .5rem;text-align:left;vertical-align:top;overflow-wrap:break-word}
th{background:#eef2f7}.lead{font-size:1.15rem;font-weight:700;margin:.8rem 0 .2rem}.note{color:#4b5768;font-size:.86rem}
pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f6f9;padding:.5rem;font-size:.78rem;margin:.2rem 0 .8rem}p.text{white-space:pre-wrap;margin:.2rem 0}
@media print{body{margin:0}tr,pre{break-inside:avoid}}
"""
_HASH = base64.b64encode(hashlib.sha256(_STYLE.encode()).digest()).decode()
CSP = f"default-src 'none'; style-src 'sha256-{_HASH}'; base-uri 'none'; form-action 'none'"


def clock(ts):
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")


def _table(head, rows):
    cells = "".join(f"<th>{escape(h)}</th>" for h in head)
    body = "".join("<tr>" + "".join(f"<td>{escape(str(c))}</td>" for c in row) + "</tr>" for row in rows)
    return f"<table><thead><tr>{cells}</tr></thead><tbody>{body}</tbody></table>"


def _asset(detail, ip):
    asset = detail["assets"].get(ip)
    if not asset:
        return f"{ip} (자산 목록에 없음)"
    return f"{asset['name']} {ip} · {asset['role']}" + (" · 여러 사용자가 공유" if asset["shared"] else "")


def render(detail, overview, evidence):
    raw_lines = list({(r["sha256"], r["no"]): r for a in detail["answers"].values() for r in a["raw_lines"]}.values())
    number, decisions = detail["incident"]["id"], detail["decisions"]
    last = decisions[-1] if decisions else None
    final = last and last["kind"] != "reopen"
    out = [f"<h1>사건 #{number} 인수인계 보고서</h1>",
           f"<p class='note'>{escape(overview['source']['name'])} · 공개 테스트베드 자료 · 내부 검토용(원래 IP와 계정 포함)</p>"]
    if final:
        out.append(f"<p class='lead'>판단: {escape(rules.DECISIONS[last['kind']])}</p>"
                   f"<p class='text'>{escape(last['reason'])}</p><p class='note'>{clock(last['at'])}에 그때의 기준으로 내린 판단</p>")
        if detail["evaluation"]["blocked"].get(last["kind"]):
            out.append("<p>지금의 기준으로는 이 판단을 다시 내릴 수 없습니다. 기록된 판단은 바뀌지 않습니다. "
                       "'현재 기준으로 확인하지 못한 사항'을 보십시오.</p>")
        out.append("<h2>다음 할 일</h2>" + (f"<p class='text'>{escape(last['next_steps'])}</p>"
                                        if last["next_steps"] else "<p>없음</p>"))
    else:
        out.append("<p class='lead'>판단 전 초안</p><p>아직 최종 판단이 없습니다.</p>")
    suspicious = [i["question"] for i in detail["evaluation"]["open_items"] if i["suspicious"]]
    out.append("<h2>의심 근거</h2>" + (_table(("질문", "내용"), [
        (f"{q.id} {q.text}", detail["answers"][q.id]["note"]) for q in rules.QUESTIONS if q.id in suspicious])
        if suspicious else "<p>의심 근거로 답한 질문이 없습니다.</p>"))
    if final:  # what was open when the decision was made, as recorded then
        then = last["snapshot"].get("open_items")
        then = [i for i in then if not i["suspicious"]] if then is not None else None
        out.append("<h2>판단 당시 확인하지 못한 사항</h2>" + (
            "<p>판단 당시의 확인 결과가 기록되지 않은 이전 형식의 판단입니다.</p>" if then is None else _table(
                ("질문", "상태", "필수"), [(f"{i['question']} {i['text']}", i["why"], "예" if i["required"] else "아니오")
                                       for i in then]) if then else "<p>없음</p>"))
    items = [i for i in detail["evaluation"]["open_items"] if not i["suspicious"]]
    out.append(f"<h2>{'현재 기준으로 ' if final else ''}확인하지 못한 사항</h2>" + (_table(
        ("질문", "상태", "필수"), [(f"{i['question']} {i['text']}", i["why"], "예" if i["required"] else "아니오")
                              for i in items]) if items else "<p>없음</p>"))
    pending = sum(c["unrelated"] is None for c in detail["candidates"])
    if pending:
        out.append(f"<p>검토하지 않은 연결 후보가 {pending}개 있습니다.</p>")
    out.append("<h2>사건 범위</h2>" + _table(
        ("사건", "서버", "시간", "경보", "사본 추정", "최고 등급"),
        [(f"#{m['id']}" + ("" if m["id"] == number else " (연결)"), _asset(detail, m["server"]),
          f"{clock(m['begin'])} – {clock(m['end'])}", f"{m['alerts']:,}", f"{m['copies']:,}",
          max(m["max_level"], m["copy_max_level"] or 0)) for m in detail["members"]]))
    out.append("<h2>출발지</h2>" + _table(("출발지", "경보"), [
        (_asset(detail, s["ip"]) if s["ip"] else "출발지 IP가 기록되지 않음", f"{s['n']:,}")
        for s in detail["sources"][:10]]))
    if len(detail["sources"]) > 10:
        out.append(f"<p class='note'>출발지 {len(detail['sources'])}곳 중 10곳만 표시</p>")
    activities = sorted(detail["activities"], key=lambda a: (-a["level"], a["first"]))
    out.append("<h2>활동</h2>" + _table(("처음", "사건", "등급", "규칙", "건수", "로그 파일"), [
        (clock(a["first"]), f"#{a['incident']}", a["level"], f"{a['rule_id']} {a['rule_text']}", f"{a['n']:,}", a["location"])
        for a in sorted(activities[:25], key=lambda a: a["first"])]))
    if len(activities) > 25:
        out.append(f"<p class='note'>활동 {len(activities)}종 중 등급이 높은 25종만 표시</p>")
    rows = []
    for q in rules.QUESTIONS:
        a = detail["answers"].get(q.id)
        if not a:
            rows.append((f"{q.id} {q.text}", "답하지 않음", "", ""))
            continue
        basis = [f"경보 {', '.join(f'행 {i}' for i in a['alerts'])}"] if a["alerts"] else []
        basis += [_asset(detail, ip) for ip in a["assets"]]
        basis += [f"원본 {r['path']} {r['no']}행" for r in a["raw_lines"]]
        if a["source_ref"]:
            basis.append(a["source_ref"] + (f" (시스템 조회 기록 {', '.join(f'{i}번' for i in a['lookups'])})"
                                            if a["lookups"] else " (분석가의 기록. 시스템이 확인하지 않음)"))
        if a["checked_from"] is not None and a["checked_to"] is not None:
            basis.append(f"{clock(a['checked_from'])} – {clock(a['checked_to'])}")
        rows.append((f"{q.id} {q.text}", f"{rules.RESULTS[a['result']]} / {rules.OBSERVATIONS[a['observation']]}",
                     a["note"], " · ".join(basis)))
    out.append("<h2>조사 질문</h2>" + _table(("질문", "결과 / 관측", "메모", "근거"), rows))
    if detail["lookups"]:
        out.append("<h2>원본 로그 조회 기록</h2>" + _table(("번호", "로그", "범위", "찾은 글자", "결과", "표시/전체"), [
            (r["id"], f"{_asset(detail, r['server'])} {r['log']}", f"{clock(r['begin'])} – {clock(r['end'])}",
             r["text"] or "전체", STATUSES[r["status"]], f"{r['shown']:,}/{r['total']:,}") for r in detail["lookups"]]))
    if detail["links"]:
        verdicts = {"linked": "함께 조사", "unrelated": "관련 없음", "undone": "연결 해제"}
        out.append("<h2>사건 연결 이력</h2>" + _table(("시각", "사건", "판단", "메모"), [
            (clock(r["at"]), f"#{r['other']}", verdicts[r["verdict"]], r["note"]) for r in detail["links"]]))
    if len(decisions) > 1:
        out.append("<h2>판단 이력</h2>" + _table(("시각", "판단", "이유"), [
            (clock(d["at"]), rules.DECISIONS[d["kind"]], d["reason"]) for d in decisions]))
    out.append("<h2>근거 원문</h2>" + ("".join(
        f"<p class='note'>행 {a['line_no']} · {clock(a['ts'])} · {escape(a['server'])} · {escape(a['location'])} · "
        f"규칙 {escape(a['rule_id'])} 등급 {a['level']}</p><pre>{escape(a['full_log'] or a['raw'])}</pre>"
        for a in evidence) + "".join(
        f"<p class='note'>원본 로그 {escape(r['path'])} {r['no']}행 · {clock(r['ts']) if r['ts'] else '시각 없음'}</p>"
        f"<pre>{escape(r['text'])}</pre>" for r in raw_lines)
        or "<p>근거로 지정한 경보나 원본 행이 없습니다.</p>"))
    source = overview["source"]
    raw_note = (f"<li>원본 로그 행은 {escape(RAW_LICENSE)} 자료입니다. 비상업 목적에만 쓰고, 공유할 때 출처와 같은 조건을 지키십시오.</li>"
                if raw_lines else "")
    out.append("<h2>자료와 한계</h2><ul>"
               f"<li>원본 파일 SHA-256 {escape(source['sha256'])}. 근거의 '행'은 이 파일의 행 번호입니다.</li>"
               f"<li>출처: {escape(source['origin'])} · {escape(source['license'])}. 중복 표시와 사건 묶음은 이 도구가 추가했습니다.</li>"
               "<li>경보는 조사할 신호이며 침해의 확정이 아닙니다. 연결은 함께 조사한다는 뜻이며 인과관계나 같은 행위자를 뜻하지 않습니다.</li>"
               "<li>경보가 없는 구간은 활동이 없었다는 뜻이 아닙니다. 원본 로그는 조회 기록에 적힌 범위만 확인했습니다.</li>" + raw_note + "</ul>")
    return ("<!doctype html><html lang='ko'><head><meta charset='utf-8'>"
            f"<meta http-equiv='Content-Security-Policy' content=\"{CSP}\">"
            f"<title>사건 #{number} 인수인계 보고서</title><style>{_STYLE}</style></head><body><main>"
            + "".join(out) + "</main></body></html>")
