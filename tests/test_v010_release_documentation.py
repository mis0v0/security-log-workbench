"""Stable release-documentation gates; these do not claim manual acceptance."""

from pathlib import Path
import tomllib


ROOT = Path(__file__).resolve().parents[1]


def _text(path: str) -> str:
    return (ROOT / path).read_text(encoding="utf-8")


def test_historical_v010_note_and_locked_source_checkout_commands():
    project = tomllib.loads(_text("pyproject.toml"))
    assert _text("docs/releases/v0.1.0.md").startswith("# v0.1.0 로컬 릴리스 노트\n")
    assert "license" not in project["project"]
    assert project["project"]["requires-python"].startswith(">=3.12")
    readme = _text("README.md")
    note = _text("docs/releases/v0.1.0.md")
    for text in (readme, note):
        for term in ("uv sync --locked --dev", "uv run python -m app.local_web",
                     "http://127.0.0.1:8000/", "Ctrl+C", "source checkout"):
            assert term in text
    assert "git pull --ff-only" in note
    assert "schema version" in note


def test_release_scope_privacy_limits_and_support_are_explicit():
    readme = _text("SUPPORT.md")
    note = _text("docs/releases/v0.1.0.md")
    for item in (
        "애플리케이션 인증", "SSH", "웹 접근", "Path Traversal",
        "독립 관찰", "HTML", "32 KiB", "80 KiB", "96 KiB",
        "O_NOFOLLOW", "Windows", "Hosted", "Public internet",
    ):
        assert item in readme + note
    assert "실제 운영환경 탐지율이 아니" in note
    assert "사례 Timeline 전체" in note
    assert "원래 HTTP path" in note
    assert "Python 메모리" in note
    assert "삭제되지 않는다" in note
    assert "침해 사실" in note and "인과관계" in note


def test_changelog_security_and_release_gates_do_not_claim_publication():
    changelog = _text("CHANGELOG.md")
    security = _text("SECURITY.md")
    checklist = _text("docs/release_checklist.md")
    for heading in ("### 추가", "### 보안", "### 변경", "### 알려진 제한"):
        assert heading in changelog
    assert "## [0.1.0] - 2026-10-09" in changelog
    assert "Private vulnerability reporting" in security
    assert "Report a vulnerability" in security
    assert "공개 issue" in security
    assert "응답 SLA" in security
    assert "LICENSE" in checklist and "NO-GO" in checklist
    assert "Safari" in checklist and "- [ ]" in checklist
    assert "GitHub Release" in checklist and "PyPI" in checklist
    assert "수행하지 않았다" in checklist
    license_text = _text("docs/licenses/historical-project-mit.txt")
    assert license_text.startswith("The MIT License\n")
    assert "Copyright (c) 2026 misosos" in license_text
    assert "THE SOFTWARE IS PROVIDED “AS IS”" in license_text
    assert not (ROOT / "LICENSE").exists()
    assert "과거 MIT로 제공된 버전의 이용 허락에는 영향이 없다" in _text("SUPPORT.md")


def test_artifact_ignore_is_narrow_and_ci_has_no_release_authority():
    ignore = _text(".gitignore")
    workflow = _text(".github/workflows/ci.yml")
    for pattern in (
        "investigation-report.html", "investigation-report-*.html",
        "__pycache__/", ".pytest_cache/", ".env",
    ):
        assert pattern in ignore
    assert "*.html" not in ignore.splitlines()
    assert "*.log" not in ignore.splitlines()
    for contract in (
        "contents: read", "pull_request:", "main", "timeout-minutes:",
        "uv sync --dev --locked", "uv run pytest -q",
    ):
        assert contract in workflow
    assert "upload-artifact" not in workflow


def test_phase10_release_evidence_separates_remote_ci_from_manual_gates():
    readme = _text("SUPPORT.md")
    note = _text("docs/releases/v0.1.0.md")
    checklist = _text("docs/release_checklist.md")
    assert "2df45cf54f5dd062a2707b09417c9cd63cc2386a" in checklist
    assert "1,617 passed" in checklist
    assert "79/79" in checklist and "21/21" in checklist
    assert "Allow remote automation" in checklist
    assert "NO-GO" in checklist
    assert "Safari 수동 검증과 원격 CI는 아직 남아" not in readme
    assert "Safari 수동 검증과 원격 CI는 공개 릴리스 전 남은 gate" not in note


def test_phase101_voiceover_is_a_disclosed_follow_up_not_a_release_gate():
    checklist = _text("docs/release_checklist.md")
    note = _text("docs/releases/v0.1.0.md")
    readiness = _text("docs/release_readiness.md")
    assert "VoiceOver 후속 접근성 검증" in checklist
    assert "오류 안내 읽기: NOT_TESTED" in checklist
    assert "VoiceOver 미검증만으로 NO-GO로 판정하지 않는다" in checklist
    assert "WCAG 2.2 AA 준수를 주장하지 않는다" in checklist + note + readiness
    assert "Phase 10.1 로컬 릴리스 후보 접근성 수용 판정: GO" in checklist
    assert "정확한 320 CSS px" in checklist + note + readiness
    assert "이 문서 변경 커밋 자체의 원격 CI" in checklist


def test_final_release_notes_do_not_depend_on_publication_time():
    note = _text("docs/releases/v0.1.0.md")
    assert note.startswith("# v0.1.0 로컬 릴리스 노트\n")
    for temporary_claim in (
        "초안", "태그·GitHub Release는 아직 없다", "push 전까지 확인할 수 없다",
        "실제 tag·Release 전", "536a735",
    ):
        assert temporary_claim not in note
    for durable_claim in (
        "로컬 보안 로그 조사 도구", "[MIT]", "source checkout",
        "릴리스 후보의 원격 CI", "Safari WebDriver 주요 흐름",
        "정확한 320 CSS px", "VoiceOver의 나머지 읽기",
        "WCAG 2.2 AA 준수를 주장하지 않는다", "wheel/PyPI 설치는 지원하지 않는다",
    ):
        assert durable_claim in note


def test_readme_release_guidance_is_durable_and_checklist_is_historical():
    readme = _text("SUPPORT.md")
    readiness = _text("docs/release_readiness.md")
    checklist = _text("docs/release_checklist.md")
    for temporary_claim in (
        "릴리스 노트 초안", "공개 전 검토 초안", "아직 tag",
        "GitHub Release는 아직", "원격 CI는 미검증",
        "Safari 수동 키보드/확대/screen-reader 검증은 미완료",
    ):
        assert temporary_claim not in readme
    index = _text("docs/index.md")
    note = _text("docs/releases/v0.1.0.md")
    assert "releases/v0.1.0.md" in index
    for verified_or_limited in (
        "keyboard-only 주요 흐름", "visible focus", "실제 200% 확대",
        "가능한 최소 창 너비", "콘솔 오류 부재", "정확한 320 CSS px",
        "VoiceOver", "WCAG 2.2 AA 준수를 주장하지 않는다",
    ):
        assert verified_or_limited in note
    for boundary in ("실제 운영환경 탐지율", "WCAG 2.2 AA", "hosted"):
        assert boundary in readme
    assert "push 전까지 미검증" not in readiness.split("Historical repository", 1)[0]
    assert "역사적 기록" in checklist
    assert "공개 배포 여부의 현재 상태를 나타내지 않는다" in checklist
