"""The support contract states batch/live coverage boundaries that the code enforces."""

from pathlib import Path

from app.local_investigation_api import (
    _MAX_FILE_BYTES, _MAX_LINES_PER_FILE, _MAX_TEXT_BYTES,
)


ROOT = Path(__file__).resolve().parents[1]


def test_support_contract_states_input_boundaries_and_live_stop():
    text = (ROOT / "SUPPORT.md").read_text(encoding="utf-8")
    assert _MAX_FILE_BYTES == _MAX_TEXT_BYTES == 32 * 1024 and _MAX_LINES_PER_FILE == 512
    for marker in (
        "32 KiB·512줄", "잘라 내지 않고 거부", "각 요청은 독립적으로 분석",
        "하나의 시간창으로 이어지지 않고", "최대 256건·256 KiB",
        "기록을 버리지 않고 멈춥니다", "수집의 완전성을 뜻하지 않습니다",
        "docs/research/log-coverage-reliability.md",
    ):
        assert marker in text


def test_live_launchers_keep_the_documented_history_cap():
    for path in ("app/local_web.py", "app/log_collection/runtime.py", "app/live_monitoring/multi_source.py"):
        assert "LiveDetectionAccumulator(" in (ROOT / path).read_text(encoding="utf-8")
        assert "256, 256 * 1024)" in (ROOT / path).read_text(encoding="utf-8")


def test_research_record_keeps_model_and_measurement_boundaries():
    text = (ROOT / "docs/research/log-coverage-reliability.md").read_text(encoding="utf-8")
    for marker in (
        "ce3dfcf4e44010ddea5992f2fbb54f3c0b254bff", "d60f8cf9", "모형", "탐지율",
        "HISTORY_LIMIT_EXCEEDED", "사례 설계 오류", "16cd2e03",
    ):
        assert marker in text
