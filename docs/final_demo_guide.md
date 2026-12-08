# Security Log Workbench 최종 시연 가이드

## 1. 시연 목적

이 가이드는 약 5–7분 동안 비밀이 아닌 저장소 sample logs로 로컬 웹 UI의 합성 샘플·실제 로그 경로와 다운로드를 보여줍니다. CLI 시연은 선택 사항입니다. 탐지를 침해 확정이나 자동 사고 판정으로 설명하지 않습니다.

## 2. 사전 조건

- [README의 빠른 시작](../README.md)에 따라 PRIVATE 저장소에 접근하고 새 checkout의 루트에서 실행합니다.
- Python 3.12 이상과 uv가 설치되어 있어야 합니다.
- `uv sync --locked --dev`가 성공해야 합니다.
- `investigation.html`이 없어야 합니다. writer는 기존 파일을 덮어쓰지 않습니다.
- 실제 credential, 사용자 로그, LLM 또는 외부 네트워크는 필요하지 않습니다.

## 3. 실행 명령

### 0:00–0:30 — 로컬 웹 시작

```bash
uv run python -m app.local_web
```

`http://127.0.0.1:8000/`이 준비된 뒤 브라우저가 한 번 열립니다. 실패하면 주소를 직접 여십시오. 자동 열기를 끄려면 `--no-browser`를 사용합니다.

### 0:30–2:30 — 합성 샘플 체험

**샘플로 체험하기**를 누르고 첫 조사 사례를 펼쳐 Timeline과 다음 조사 단계를 확인합니다. **HTML 보고서 다운로드**는 사례 Timeline 전체가 아닌 대상별 보고서입니다.

### 2:30–4:30 — 세 sample 파일로 로컬 업로드 체험

**내 로그 분석하기**에서 `sample_logs/brute_force.log` → 애플리케이션 인증, `sample_logs/ssh_auth.log` → SSH 인증, `sample_logs/web_shell.log` → 웹 접근 칸에 각각 선택합니다. 로컬 결과와 합성 샘플 표시가 다른지 확인하고 보고서를 내려받습니다. 오류 복구 시에는 SSH 파일을 한 번 누락해 제출하고 오류 요약·필드 안내를 확인한 뒤 선택하여 다시 제출합니다.

### 기존 JSONL 웹 접근 로그의 필드 연결

**내 로그 분석 → 파일 선택과 분석 안내 → JSON 필드 매핑**을 선택합니다. 작은 JSONL 범위를 붙여넣고 **필드 이름 확인**을 누릅니다. 이 단계는 브라우저 안에서 공통 최상위 키 이름만 확인하며 값을 미리보기하거나 전송하지 않습니다. 시각·관측된 출발지 IP·HTTP 메서드·원 요청 URI·HTTP 상태에 해당하는 서로 다른 키를 직접 선택하고, 연결 확인에 체크한 뒤 **매핑 확인 후 분석하기**를 누릅니다. Nginx 설정 변경이나 파일 변환은 필요하지 않습니다.

한 줄에 평평한 JSON 객체 하나, UTF-8 32 KiB·512줄·줄당 2,048바이트·요청 96 KiB까지 지원합니다. 시각은 `2026-04-09T10:00:00+09:00`처럼 명시적 offset 또는 `Z`가 필요하며 소수 초는 최대 6자리입니다. 출발지는 scope 없는 IPv4/IPv6 literal, 메서드는 HTTP token, URI는 `/`로 시작하는 origin-form, 상태는 문자열이 아닌 100–599 정수여야 합니다. `-00:00`, 중복 키·중복 연결·중첩 객체·배열·누락·null 필수 값은 거부합니다. 추가 scalar 필드는 허용하지만 분석 속성이나 공개 근거에 넣지 않습니다. URI의 percent encoding·`+`를 추가 decode하지 않으며 없는 프로토콜·응답 크기를 만들지 않습니다.

한 줄이라도 유효하지 않으면 전체 요청을 거부합니다. 서버는 별도 로컬 `/api/v1/investigations/json-mapping` 요청을 검증하고 기존 결정적 분석·개인정보 projection을 사용합니다. 기존 텍스트·파일 API의 입력 계약은 그대로입니다. 처리 후와 입력 방식·작업 영역을 떠날 때 입력 및 연결을 지우며 연결 이력을 저장하지 않습니다. 임시 파일 정리의 기존 비정상 종료·secure erase 한계는 그대로입니다.

**필드 이름을 연결해도 그 값의 실제 의미나 로그의 진위가 검증되는 것은 아닙니다.** 같은 타입의 다른 IP나 시각을 잘못 연결하는 것은 형식 검사만으로 구분할 수 없습니다. 원본 수집 설정에서 의미를 확인해야 하며, 결과는 사용자가 선택한 연결을 전제로 합니다. 이는 합성 호환성 검증이며 실제 로그의 정답·탐지 정확도 검증이나 운영 승인이 아닙니다.

### 선택 사항 — CLI 분석

```bash
uv run python -m app.main
```

### 선택 사항 — CLI HTML 생성과 수동 열기

```bash
uv run python -m app.main --html-report investigation.html
open investigation.html
```

`open`은 macOS용입니다. 다른 환경에서는 로컬 브라우저의 파일 열기 기능으로 `investigation.html`을 직접 여십시오. CLI는 브라우저를 자동으로 열지 않습니다.

### 선택 사항 — 개발 API 상태 확인

시간이 남을 때만 첫 번째 터미널에서 실행합니다.

```bash
uv run uvicorn app.api:app --host 127.0.0.1 --port 8000 --no-access-log --no-proxy-headers
```

두 번째 터미널에서 확인합니다.

```bash
curl --fail --silent http://127.0.0.1:8000/api/health
```

## 4. 화면에서 확인할 결과

- 도움말에 `--linux-audit PATH`와 `--html-report PATH`가 보입니다.
- CLI에서 `brute_force`, `password_spraying_like`, `path_traversal`과 레이블이 있는 증거를 확인할 수 있습니다.
- `failed_to_successful_login`과 `brute_force_to_successful_login`은 지원되는 시간 기반 상관관계 예입니다.
- 위험도 `HIGH`, `MEDIUM`, `LOW`와 별도의 confidence가 표시됩니다.
- HTML 생성 후 `HTML investigation report created.`가 표시됩니다.
- HTML 요약에는 분석 대상 10, HIGH 4, MEDIUM 1, LOW 5, 지원 탐지 관찰 4, 지원 상관관계 관찰 3이 표시됩니다.
- 조사 순서의 처음 네 대상은 `10.0.0.5`, `192.168.1.20`, `192.168.1.30`, `192.168.1.60` 순서입니다.
- 분석 대상 상세정보에서 증거, 기존 평가 근거, 유형별 해석 유의사항과 고정된 다음 조사 단계를 확인합니다.
- 상관된 계정은 실제 이름 대신 보고서 내부에서만 유효한 `Account N` 별칭으로 표시됩니다.
- API 상태 응답은 `{"status":"ok"}`입니다.
- 로컬 웹에서 샘플과 세 sample 파일 업로드는 서로 다른 결과 맥락으로 표시됩니다. 첫 사례를 10초, 묶인 이유를 30초, 다음 단계를 60초 안에 찾는 것은 수동 사용성 목표이며 실제 참가자 연구로 입증한 값은 아닙니다.

## 5. 결과별 권장 설명

- **Brute Force**: 한 IP에서 짧은 시간에 단일 계정으로 집중된 인증 실패 관찰입니다. 실패 횟수와 시간 범위를 근거로 보여주되 계정 침해로 단정하지 않습니다.
- **Password Spraying-like**: 짧은 시간에 여러 계정으로 분산된 인증 실패 관찰입니다. 동일한 인증정보 재사용은 현재 로그가 증명하지 못합니다.
- **Path Traversal**: URL decoding 뒤 상위 경로 접근 패턴이 관찰되었습니다. HTTP 200만으로 파일 접근이나 데이터 노출 성공을 판단할 수 없습니다.
- **상관관계**: 인증 실패 뒤 같은 계정의 로그인 성공이 시간 범위 안에서 함께 관찰된 것입니다. 관계는 조사 우선순위를 돕지만 인과관계나 공격 성공을 증명하지 않습니다.
- **위험도와 confidence**: 기존 분석이 계산한 서로 다른 값입니다. HTML 조사 순서는 탐색을 돕는 표시 순서일 뿐 새로운 보안 점수가 아닙니다.
- **다음 조사 단계**: 고정 allowlist의 검토·확인 지침이며 LLM이 생성한 명령이나 자동 차단 권고가 아닙니다.

## 6. 개인정보 및 해석 경고

HTML에는 원본 로그, 원래 HTTP path와 전체 query, 원래 계정 이름, credential, Linux Audit argv·`PROCTITLE`·raw record·실행 경로·세션 상세가 포함되지 않습니다. `Account N`은 한 보고서 안의 상관 참조일 뿐 실제 사용자 신원이나 보고서 간 안정 ID가 아닙니다.

그래도 IP, 위험도, 관찰 내용과 상관관계는 민감합니다. 보고서를 승인된 위치에 저장·공유하고 조직의 보존·삭제 정책을 따르십시오. 탐지는 침해 확정이 아니고, 상관관계는 인과관계가 아니며, 로그인 성공이나 HTTP 200은 공격 성공을 입증하지 않습니다.

## 7. 안전한 정리

API를 실행했다면 해당 터미널에서 `Ctrl-C`로 종료합니다. 다음 명령은 이 시연 절차가 저장소 루트에 새로 만든 `investigation.html` 하나만 제거합니다. 파일이 다른 목적으로 만들어졌다면 실행하지 마십시오.

```bash
rm -- investigation.html
```

디렉터리 전체 삭제, wildcard 또는 재귀 삭제 명령은 사용하지 않습니다.

## 8. 문제 해결

- `uv`를 찾을 수 없으면 공식 uv 설치 안내에 따라 설치한 뒤 `uv sync --locked --dev`를 다시 실행합니다.
- HTML 대상이 유효하지 않으면 소문자 `.html` suffix인지, 부모 디렉터리가 이미 존재하는 실제 디렉터리인지, 대상이 아직 존재하지 않는지 확인합니다. 오류 메시지는 경로나 내부 예외를 노출하지 않습니다.
- Linux Audit 입력이 거부되면 비어 있지 않은 일반 파일인지와 동일 파일을 중복 지정하지 않았는지 확인합니다. CLI 오류는 입력 번호로 식별합니다.
- API가 응답하지 않으면 로컬 웹 또는 uvicorn 터미널이 실행 중인지와 `http://127.0.0.1:8000/api/health`를 사용했는지 확인합니다. 포트 충돌이면 해당 서버를 종료하거나 `app.local_web --port 8001`처럼 허용 포트를 하나 지정합니다.
- 세 파일 중 하나가 누락되면 오류 요약과 해당 필드 오류를 확인하고 채운 뒤 다시 제출합니다. 지원하지 않는 형식 오류는 파일 종류와 입력칸의 대응을 먼저 확인합니다.
- `/api/analyze`는 `.log` 또는 `.txt`인 `application_file`, `ssh_file`, `access_file` 세 multipart 파일을 모두 요구합니다.
- 보고서 생성 실패 뒤에는 성공 메시지나 부분 텍스트 보고서가 출력되지 않습니다. 원인을 확인한 후 새 대상 이름으로 다시 시도하십시오.

## 대표 탐지 실험 재현

개발 환경에서 합성 로그로만 실행합니다. INSTALL_HOLD 상태를 유지합니다.

~~~bash
uv run python -m app.evaluation.brute_window_cli --format text
uv run python -m app.evaluation.detector_accuracy_cli --format text
~~~

첫 명령은 24개 정책 비교에서 whole-span 9/0/9/5, 후보 C 17/0/1/5를 출력합니다(TP/FP/FN/TN). 두 번째 명령에서 46개 시나리오, 현재 제품 Brute 4/0/0/3 및 운영 맥락상 오경보 후보 7건을 확인합니다. [하나의 로그에서 선택 근거를 확인하는 방법](case_study_brute_force_window.md) · [지원·보안 계약](../SUPPORT.md)
