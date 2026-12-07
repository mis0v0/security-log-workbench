# Security Log Investigation Workbench

인증·웹 접근 로그에서 조사할 관찰과 근거를 정리하는 **방어 목적의 로컬 조사 보조 도구**입니다. 결정적 규칙을 적용하고 탐지 근거, 시간 관계, 위험도와 검토 상태를 구분해 보여줍니다.

## 대표 사례 — 늦은 실패 한 건에 가려진 로그인 실패 집중 구간

같은 IP·계정에서 20초 동안 다섯 번 로그인에 실패한 뒤 70초에 실패 한 건이 더 발생하면, 기존 규칙은 실패 전체의 시간 폭을 검사해 탐지를 놓쳤습니다. 파서가 6건을 모두 전달한다는 점을 확인하고 IP·계정별 60초 창에서 근거로 사용할 실패 집합을 선택하도록 변경했습니다. 선택 창은 IP 전체 통계와 분리하며 후속 관계와 조사 사례가 같은 실행의 근거를 사용하는지 검증합니다.

| 평가 | 결과 |
| --- | --- |
| 24개 합성 시나리오 정책 비교 | Whole-span TP 9 / FP 0 / FN 9 / TN 5, Recall 50.0%. 후보 C TP 17 / FP 0 / FN 1 / TN 5, Recall 94.4%. 미결 1건 제외. 후보의 FN 1건은 두 계정의 동률 창에서 단일 evidence 선택을 보류한 사례. |
| 별도의 46개 합성 시나리오 제품 회귀 | 시나리오 × 주체 × 탐지기 평가 행 기준 양성 26, 음성 18, 미결 2. 확정 패턴에서 7개 탐지기 FP·FN 0, 운영 맥락상 오경보 후보 7건. 현재 Brute TP 4 / FP 0 / FN 0 / TN 3. |

두 평가는 입력과 평가 단위가 다릅니다. 운영 탐지율과 SIEM 비교 성능은 측정하지 않았습니다. [사례 및 재현 명령](docs/case_study_brute_force_window.md)

## 조사 흐름

**파일·텍스트 → 입력 품질 → 탐지와 근거 → 관계·위험도 → 검토 큐와 활동 흐름 → HTML 보고서**

![합성 로그로 만든 로컬 검토 큐](docs/images/review-queue-36-13a1/01-desktop-default-1440.png)

저장소에 보존된 합성 데이터 화면입니다. 로컬 조사에서는 애플리케이션 인증, 제한된 OpenSSH 인증, 웹 access를 다룹니다. Linux Audit은 별도 조사 흐름을 사용합니다. [아키텍처](docs/architecture.md) · [지원 입력과 실시간 모니터링](SUPPORT.md)

## 빠른 시작

macOS 또는 Linux의 **Python 3.12 이상** 환경에서 [uv](https://docs.astral.sh/uv/)로 실행합니다.

```bash
git clone https://github.com/mis0v0/ai-security-log-analyzer.git
cd ai-security-log-analyzer
uv sync --locked --dev
uv run python -m app.local_web
```

`http://127.0.0.1:8000/`을 열고 예시 데이터 또는 직접 고른 로컬 로그를 분석합니다. 터미널에서 `Ctrl+C`로 종료하십시오. 현재 공식 방식은 **source checkout**이며 wheel·PyPI와 standalone 다운로드는 지원하지 않습니다. 포트 포워딩하거나 인터넷에 공개하지 마십시오. 자세한 첫 실행은 [로컬 웹 시연 안내](docs/final_demo_guide.md)를 따르십시오.

**INSTALL_HOLD** 상태입니다. 이 경로는 합성 데이터로 개발 환경을 재현하는 데 사용합니다.

## 결과 해석과 보안 상태

- 로그인 성공은 공격 성공을 입증하지 않습니다. HTTP 200은 유출을 입증하지 않습니다. 이벤트 관계에 인과관계를 부여하려면 별도 근거가 필요합니다. 결과가 없다고 안전한 것은 아닙니다.
- 기본 분석은 외부 LLM을 호출하지 않습니다. Gemini helper는 제품 실행 경로에 연결되어 있지 않습니다. 외부 AI와 분석가 판단의 수동 반입·검증은 미병합 DDR 연구입니다.
- 원본 로그·credential·개인정보를 공개 Issue에 올리지 마십시오. 임시 자료는 비정상 종료 후 남을 수 있습니다. [상세 지원·보안 계약](SUPPORT.md) · [취약점 신고](SECURITY.md)

[문서 지도](docs/index.md) · [연구 인덱스](docs/research_index.md) · [라이선스](LICENSE)
