"""CLF/Combined request-target semantics (synthetic inputs only).

Expected values are derived from RFC 9112 section 3.2.1, not copied from the
implementation: origin-form = absolute-path [ "?" query ], where absolute-path
is 1*( "/" segment ) and a segment may be empty. A leading "//" in a logged
origin-form target is therefore part of the path, never a URI authority.
"""

from datetime import timezone
from urllib.parse import urlsplit

import pytest

from app.detector.web_attack import detect_path_traversal, detect_web_observations
from app.parser.access_log import parse_access_log


def _line(target, status=404, method="GET"):
    return (f'192.0.2.40 - - [07/Dec/2025:20:12:45 +0100] "{method} {target} HTTP/1.1" '
            f'{status} 0 "-" "synthetic-agent"')


def _http(target):
    event = parse_access_log(_line(target))
    assert event is not None
    return event.http.path, event.http.query


ORIGIN_FORM = [
    # Unchanged single-slash cases (existing contract).
    ("/", "/", None),
    ("/a", "/a", None),
    ("/a?b=c", "/a", "b=c"),
    ("/a?", "/a", None),
    ("/a?x=1?y=2", "/a", "x=1?y=2"),
    ("/a//b", "/a//b", None),
    ("/a;p?x", "/a;p", "x"),
    ("/%2F%2Fa", "/%2F%2Fa", None),
    ("/a%3Fb?c=%23", "/a%3Fb", "c=%23"),
    # Leading empty segments: previously reinterpreted as an authority.
    ("//.git/config", "//.git/config", None),
    ("//wp-login.php", "//wp-login.php", None),
    ("///x/y", "///x/y", None),
    ("//", "//", None),
    ("//?q=1", "//", "q=1"),
    ("//host-looking/a?x=1?y=2", "//host-looking/a", "x=1?y=2"),
    ("//..//etc/passwd", "//..//etc/passwd", None),
    ("//%2e%2e/x?y", "//%2e%2e/x", "y"),
]


@pytest.mark.parametrize("target,path,query", ORIGIN_FORM)
def test_origin_form_path_and_query_follow_http_grammar(target, path, query):
    assert _http(target) == (path, query)


def test_leading_slashes_do_not_change_record_admission():
    # "[" was accepted in a single-slash path but rejected after "//" only because
    # the bracket was read as an IPv6 authority. Admission must not depend on that.
    assert _http("/[x") == ("/[x", None)
    assert _http("//[x") == ("//[x", None)


@pytest.mark.parametrize("target,path,query", [
    ("/a#frag", "/a", None), ("/a?x#frag", "/a", "x"), ("//a#frag?x", "//a", None),
])
def test_existing_fragment_disposition_is_unchanged_for_both_slash_forms(target, path, query):
    # A logged "#" is outside origin-form; the CLF parser historically dropped the
    # fragment. This fix neither starts rejecting nor starts preserving it.
    assert _http(target) == (path, query)


SINGLE_SLASH_CORPUS = [
    "/", "/index.html", "/a/b/c", "/a?", "/a??", "/a?=", "/a?x=1&y=2", "/a?x=%20+y",
    "/a;b;c", "/a:b@c", "/a/./b/../c", "/%7Euser/", "/a?b#c", "/a#b?c", "/x.php?q=<s>",
    "/a?x=http://h/y", "/%E2%9C%93?q=%E2%9C%93", "/a[b]", "/a%00b",
]


@pytest.mark.parametrize("target", SINGLE_SLASH_CORPUS)
def test_single_slash_targets_keep_the_previous_urlsplit_result(target):
    reference = urlsplit(target)
    assert _http(target) == (reference.path, reference.query or None)


@pytest.mark.parametrize("target", [
    "http://h.example/a?x=1", "https://h.example", "*", "h.example:443", "a/b", "?x",
])
def test_non_origin_targets_keep_the_existing_disposition(target):
    # Absolute/asterisk/authority-like and relative strings are not newly supported
    # or newly rejected by this change; they still use the previous URI parsing.
    reference = urlsplit(target)
    assert _http(target) == (reference.path, reference.query or None)


def test_invalid_non_origin_target_is_still_rejected():
    with pytest.raises(ValueError, match="Invalid access request target"):
        parse_access_log(_line("http://[::1/a"))


@pytest.mark.parametrize("target", [r"//a\x01b", r"//a\qb", "//a b"])
def test_log_escape_and_control_contracts_are_unchanged(target):
    with pytest.raises(ValueError):
        parse_access_log(_line(target))


def test_log_escaped_quote_is_decoded_once_and_kept_in_path():
    assert _http(r'//a\"b?c') == ('//a"b', "c")


def test_raw_record_is_preserved_unchanged():
    line = _line("//.git/config")
    assert parse_access_log(line).raw == line


def _utc(target, status=404):
    event = parse_access_log(_line(target, status))
    event.timestamp = event.timestamp.astimezone(timezone.utc)
    return event


@pytest.mark.parametrize("target,pattern", [
    ("//.git/config", "SENSITIVE_VCS_METADATA"),
    ("//.env", "SENSITIVE_ENV_FILE"),
    ("/.git/config", "SENSITIVE_VCS_METADATA"),
])
def test_sensitive_resource_observation_sees_the_logged_path(target, pattern):
    result = detect_web_observations([_utc(target)])["sensitive_resource_probing_like"]
    assert result.is_detected
    values = {item.type: item.value for item in result.evidence}
    assert values["pattern_id"] == pattern and values["request_count"] == 1
    # Evidence carries the fixed pattern id and count only, never the target.
    assert not any(type(item.value) is str and (".git" in item.value or ".env" in item.value)
                   for item in result.evidence)


@pytest.mark.parametrize("target", ["//static/app.css", "//", "//a//b?x=1", "///index.html"])
def test_benign_double_slash_paths_do_not_create_observations(target):
    results = detect_web_observations([_utc(target, 200)])
    assert not any(item.is_detected for item in results.values())
    assert not detect_path_traversal(_utc(target, 200).http.path).is_detected


def test_parent_segment_after_leading_slashes_reaches_path_traversal():
    result = detect_path_traversal(_http("//..//etc/passwd")[0])
    assert result.is_detected
    kinds = {item.value for item in result.evidence if item.type == "path_observation_kind"}
    assert kinds == {"PATH_PARENT_SEGMENT"}
