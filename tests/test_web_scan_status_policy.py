"""Which recorded statuses count toward the Web Scanning-like error condition.

Expected values come from the sources in docs/research/real-log-detection-refinement.md,
not from the implementation:
- nginx src/http/ngx_http_request.h defines 499 (NGX_HTTP_CLIENT_CLOSED_REQUEST)
  as a code nginx introduces "to log such situation when a client has closed the
  connection before we even try to send the HTTP header"; no response was sent,
  so the record says nothing about whether the target exists or was refused.
- Wazuh 0245-web_rules.xml rule 31141 (child of 31101) re-classifies 499, so it
  never reaches the 31151 repeated-4xx count; 444 is not excluded there.
- RFC 9110 section 15.5 4xx responses, and a 444 drop, are server decisions and stay counted.
Request and distinct-target counts are unchanged: an uncounted 499 is still a request.
"""

import json
from dataclasses import replace
from datetime import datetime, timedelta, timezone

import pytest

from app.analyzer.web_observation_projection import project_web_observation
from app.detector.web_attack import detect_web_observations
from app.main import analyze
from app.models.schemas import HttpContext, NormalizedEvent


START = datetime(2026, 10, 8, tzinfo=timezone.utc)


def _event(target, seconds=0, status=200):
    return NormalizedEvent(
        timestamp=START + timedelta(seconds=seconds), event_type="http_request",
        source="access_log", user=None, src_ip="198.51.100.20", dst_ip=None,
        application=None, protocol="HTTP/1.1", user_agent=None, raw="",
        http=HttpContext("GET", target, status, 0, None),
    )


def _scan(events):
    return detect_web_observations(events)["web_scanning_like"]


def _page_load(t0=0, aborted=3):
    page = [_event("/product-1.html", t0)]
    assets = [_event(f"/static/p{i}.webp", t0 + 1) for i in range(6)]
    cancelled = [_event(f"/static/late{i}.webp", t0 + 2, 499) for i in range(aborted)]
    return page + assets + cancelled


def _counts(result):
    safe = project_web_observation("web_scanning_like", result)
    return safe.request_count, safe.distinct_target_count, safe.client_error_count


def test_client_closed_records_alone_do_not_satisfy_the_error_condition():
    assert not _scan(_page_load()).is_detected
    assert not _scan(_page_load(aborted=12)).is_detected
    probes = [_event(f"/probe{i}.php", i * 2, 499) for i in range(8)]
    assert not _scan(probes).is_detected  # documented limitation: an abort-only scan is not observed


def test_uncounted_499_still_counts_as_request_and_distinct_target():
    events = [_event(f"/probe{i}.php", i, 404) for i in range(3)]
    events += [_event(f"/late{i}.webp", 3 + i, 499) for i in range(3)]
    result = _scan(events)
    assert result.is_detected
    assert _counts(result) == (6, 6, 3)


@pytest.mark.parametrize("status", [400, 401, 403, 404, 405, 408, 429, 444, 451, 498])
def test_every_other_4xx_record_including_444_still_counts(status):
    events = [_event(f"/probe{i}.php", i, status) for i in range(3)]
    events += [_event(f"/ok{i}.html", 3 + i) for i in range(3)]
    result = _scan(events)
    assert result.is_detected
    assert _counts(result) == (6, 6, 3)


@pytest.mark.parametrize("status", [200, 304, 399, 500, 503])
def test_non_4xx_records_were_and_remain_uncounted(status):
    events = [_event(f"/probe{i}.php", i, status) for i in range(6)]
    assert not _scan(events).is_detected


def test_threshold_boundary_around_an_uncounted_499():
    two = [_event(f"/probe{i}.php", i, 404) for i in range(2)] + [_event("/z.php", 2, 499)]
    two += [_event(f"/ok{i}.html", 3 + i) for i in range(3)]
    assert not _scan(two).is_detected
    three = two + [_event("/probe9.php", 6, 404)]
    assert _counts(_scan(three)) == (7, 7, 3)


def test_later_window_still_forms_when_the_earlier_abort_window_no_longer_counts():
    probes = [_event(f"/probe{i}.php", 600 + i, 404) for i in range(6)]
    result = _scan(_page_load() + probes)
    assert result.is_detected
    start, end = result.evidence[0].time_range
    assert (start, end) == (START + timedelta(seconds=600), START + timedelta(seconds=605))
    assert _counts(result) == (6, 6, 6)


def test_mixed_window_counts_only_non_499_errors():
    events = _page_load() + [_event(f"/probe{i}.php", 5 + i, 404) for i in range(3)]
    result = _scan(events)
    assert result.is_detected
    assert _counts(result) == (13, 13, 3)


def test_499_does_not_change_the_other_web_observations():
    for status in (404, 499):
        result = detect_web_observations([_event("/.env", 0, status)])
        assert result["sensitive_resource_probing_like"].is_detected


def test_input_order_does_not_change_the_result():
    events = _page_load() + [_event(f"/probe{i}.php", 5 + i, 404) for i in range(3)]
    assert _scan(events) == _scan(list(reversed(events)))
    assert _scan([replace(e) for e in events[::2] + events[1::2]]) == _scan(events)


def _clf(ip, offset, target, status, size):
    ts = (START + timedelta(seconds=offset)).strftime("%d/%b/%Y:%H:%M:%S +0000")
    return f'{ip} - - [{ts}] "GET {target} HTTP/1.1" {status} {size} "-" "synthetic-ua"'


def _json(ip, offset, target, status, size):
    return json.dumps({
        "profile": "asla-nginx-access-v1", "time_iso8601": (START + timedelta(seconds=offset)).isoformat(),
        "remote_addr": ip, "request_method": "GET", "request_uri": target,
        "server_protocol": "HTTP/1.1", "status": status, "body_bytes_sent": size,
    })


STEPS = (
    [(0, "/product-1.html", 200, 3000)] + [(1, f"/static/p{i}.webp", 200, 400) for i in range(6)]
    + [(2, f"/static/late{i}.webp", 499, 0) for i in range(3)]
)
PROBE_STEPS = [(i, f"/secret-backup{i}.php", 444, 0) for i in range(3)] + [(4 + i, f"/ok{i}.html", 200, 9) for i in range(3)]


@pytest.mark.parametrize("fmt", [_clf, _json])
def test_pipeline_applies_the_same_status_policy_to_clf_and_the_nginx_profile(tmp_path, fmt):
    lines = [fmt("192.0.2.31", *step) for step in STEPS]
    lines += [fmt("192.0.2.32", *step) for step in PROBE_STEPS]
    path = tmp_path / "access.log"
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    results = analyze([{"source": "access", "path": str(path)}])["results"]
    assert not results["192.0.2.31"]["detections"]["web_scanning_like"].is_detected
    probing = results["192.0.2.32"]["detections"]["web_scanning_like"]
    assert probing.is_detected
    assert {e.type: e.value for e in probing.evidence}["client_error_count"] == 3
    assert results["192.0.2.32"]["risk_level"] == "LOW"  # unchanged risk mapping
    evidence_text = repr([e.value for r in results.values()
                          for d in r["detections"].values() for e in d.evidence])
    assert "secret-backup" not in evidence_text and "late" not in evidence_text
