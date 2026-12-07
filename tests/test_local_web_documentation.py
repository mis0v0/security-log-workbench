"""Stable beginner entry-point and privacy boundaries in user documents."""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def test_readme_starts_with_working_loopback_web_command():
    text = (ROOT / "README.md").read_text(encoding="utf-8")
    quick = text.split("## 빠른 시작", 1)[1].split("## 결과 해석과 보안 상태", 1)[0]
    for command in (
        "git clone https://github.com/mis0v0/ai-security-log-analyzer.git",
        "cd ai-security-log-analyzer", "uv sync --locked --dev",
        "uv run python -m app.local_web",
    ):
        assert command in quick
    assert "127.0.0.1:8000" in quick
    assert "Ctrl+C" in quick
    guide = (ROOT / "docs/final_demo_guide.md").read_text(encoding="utf-8")
    assert "--no-browser" in guide
    assert "--port 8001" in guide
    assert "uv run python -m app.local_web --reload" not in quick
    assert "127.0.0.1" in quick and "인터넷에 공개하지 마십시오" in text


def test_first_user_guidance_keeps_storage_and_report_limits_visible():
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    guide = (ROOT / "docs/final_demo_guide.md").read_text(encoding="utf-8")
    design = (ROOT / "docs/web_application_design.md").read_text(encoding="utf-8")
    assert "uv run python -m app.local_web" in readme
    for text in (guide,):
        assert "uv run python -m app.local_web" in text
        assert "sample_logs/brute_force.log" in text
        assert "sample_logs/ssh_auth.log" in text
        assert "sample_logs/web_shell.log" in text
        assert "Timeline" in text
    for limit in ("32 KiB", "80 KiB", "96 KiB", "2048", "512"):
        assert limit in design
    assert "임시 자료" in readme and "비정상 종료" in readme
    assert "LLM을 호출하지" in readme
    assert "실시간 모니터링" in readme
    assert "Phase 5.5" in design
    assert "Hosted upload" in design and "no-go" in design
