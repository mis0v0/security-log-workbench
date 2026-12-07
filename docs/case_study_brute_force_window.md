# 대표 문제 해결 사례 — 짧은 로그인 실패 burst를 놓친 Brute Force 탐지

> **기준 문서.** 이 사례의 요약 기준 문서다. 단계별 원본 기록(36.9C–36.9G-R2-R2-R2)은 당시 시점과 검증 범위를 그대로 보존하며, 수치가 다르게 보이면 각 기록의 "당시 기준 SHA"를 먼저 확인한다.
> 모든 탐지 수치는 **직접 작성한 합성 로그**에서 나왔다. 격리 실험실에서 실제 OpenSSH가 만든 17줄 로그는 보조 확인으로만 썼다. **실제 운영 로그로 측정한 정확도는 없다.**

## 한눈에 보기

| 항목 | 내용 |
|---|---|
| 문제 | 같은 IP·계정의 5회/20초 실패 뒤 70초 시점에 실패가 1건 더 있으면 Brute Force를 탐지하지 못함 |
| 원인 | 탐지 규칙이 "어느 60초 구간"이 아니라 **IP의 실패 전체 min–max 폭**이 60초 이하인지 검사함 |
| 수정 | IP·계정별 60초 sliding window(Candidate C)를 Brute 전용 내부 Context로 계산. IP 전체 통계와 Password Spray 의미는 그대로 둠 |
| 결과(같은 24개 합성 시나리오) | 기존 규칙 TP 9 / FN 9 → 채택 후보 TP 17 / FN 1, 두 정책 모두 FP 0 |
| 결과(36.9C 46개 합성 시나리오, Brute) | TP 3 / FN 1 → TP 4 / FN 0, FP 0 유지 |
| 수정 후 독립 재검증 | 세 번 HOLD(다른 분석 실행의 근거가 Case에 붙는 결함) → 세 번 보완 후 종결 |

## 1. 무엇이 문제였나

[36.9C 탐지 정확도 평가](detector_accuracy_evaluation_36_9c.md)는 46개 합성 시나리오에 "패턴 존재/부재" 라벨을 **탐지 결과를 보기 전에** 붙이고 7개 탐지기를 채점했다. Brute Force에서 미탐 1건이 나왔다.

`sample_logs/detector_accuracy/bf_burst_with_late_noise.log`:

```text
2026-10-30 09:00:00 … 09:00:20   login_failed 5회 (같은 계정·같은 IP, 5초 간격)
2026-10-30 09:01:10              login_failed 1회 추가
```

처음 20초에 5회 실패가 몰려 있으므로 라벨은 "패턴 존재"다. 그러나 탐지기는 경보를 내지 않았다. 이 패턴은 반복 비밀번호 추측([MITRE ATT&CK T1110.001](https://attack.mitre.org/techniques/T1110/001/))에서 관찰될 수 있는 형태다. 마지막 실패가 이전의 밀집 구간을 지우는 집계 결함을 이 fixture에서 확인했다.

## 2. 어떻게 재현했나

저장소에서 그대로 실행할 수 있다(로컬 파일만 읽고 네트워크를 쓰지 않는다).

```bash
uv sync --locked --dev
uv run python - <<'PY'
from app.analyzer.pipeline import detect_attacks, load_normalized_logs
from app.detector.brute_force import detect_brute_force, group_failures_by_ip, summarize_ip_failures

ip = "198.51.100.23"
path = "sample_logs/detector_accuracy/bf_burst_with_late_noise.log"
events = load_normalized_logs([{"source": "application", "path": path}])
features = summarize_ip_failures(events)[ip]
failures = group_failures_by_ip(events)[ip]
print("IP 전체 feature:", features["failure_count"], "회 /", features["window_seconds"], "초, within_window =", features["within_window"])
print("수정 전 규칙(whole-span):", detect_brute_force(features, failures).is_detected)
result = detect_attacks(events)[ip]["detections"]["brute_force"]
evidence = {item.type: item.value for item in result.evidence}
print("현재 Production(IP·계정별 창):", result.is_detected,
      "| 선택 창", evidence["multiple_login_failures"], "회 /", evidence["failures_within_short_window"], "초")
PY
```

2026-12-07 실행 결과(macOS, Python 3.12, 코드 기준 `main` `7cddeda`):

```text
IP 전체 feature: 6 회 / 70.0 초, within_window = False
수정 전 규칙(whole-span): False
현재 Production(IP·계정별 창): True | 선택 창 5 회 / 20.0 초
```

`detect_brute_force()`는 수정 전 규칙을 비교용으로 그대로 남겨 둔 함수다. 실제 분석 경로(`detect_attacks()`)는 수정된 규칙을 쓴다.

## 3. 처음에 무엇을 의심했나

미탐이 Parser 문제인지 Detector 문제인지부터 분리했다. 이벤트가 정규화 단계에서 빠졌다면 탐지 규칙을 고칠 이유가 없기 때문이다.

- Parser는 6건을 모두 `login_failed`로 정규화했고 계정·IP·aware timestamp를 보존했다([36.9C 시나리오별 결과](detector_accuracy_evaluation_36_9c.md), [36.9D §4](brute_force_window_semantics_evaluation_36_9d.md)).
- 파이프라인은 그 6건을 빠짐없이 같은 IP의 탐지기에 전달했다.

따라서 Parser 누락이 아니라 **탐지 규칙의 집계 방식**이 원인이었다. 36.9C에서는 규칙을 바로 고치지 않고 "미탐 1건"으로 기록만 했다. 평가 단계와 수정 단계를 분리하기 위해서였다.

## 4. 실제 원인은 무엇이었나

`app/detector/brute_force.py`의 수정 전 조건(`detect_brute_force()`, `summarize_ip_failures()`):

- 같은 IP의 `login_failed` **전체**가 5회 이상
- 알려진 고유 계정이 정확히 1개
- 전체 실패의 `max(timestamp) - min(timestamp) ≤ 60초`

세 번째 조건은 "60초 안에 5회가 있었는가"가 아니라 "모든 실패가 60초 안에 들어오는가"를 묻는다. 그래서 늦은 실패 한 건이 폭을 70초로 늘리면 앞의 burst가 사라진다.

고치기 어려웠던 이유는 `summarize_ip_failures()`의 결과(`failure_count`, `within_window` 등)를 **Password Spraying-like 탐지와 Risk 설명도 함께 쓴다**는 점이었다. 이 값을 창 기준으로 바꾸면 Brute 미탐은 줄어도 Spray·Risk의 의미가 조용히 바뀐다([36.9D §11](brute_force_window_semantics_evaluation_36_9d.md)).

## 5. 어떤 대안을 비교했나

### 5.1 탐지 정책 — 같은 24개 합성 시나리오, 같은 라벨

[36.9D](brute_force_window_semantics_evaluation_36_9d.md)는 Production을 바꾸지 않고 평가 전용 코드(`app/evaluation/brute_window_policy.py`)로 네 정책을 나란히 돌렸다. Corpus는 `sample_logs/brute_window_evaluation/`의 24개 fixture와 사전 작성된 `manifest.json` 라벨이다. 60초/61초 경계, 입력 순서 역전, 중복 행, 계정 누락, 공유 NAT, 계정 동률 등을 담았다.

| 정책 | TP | FP | FN | TN | Recall |
|---|---:|---:|---:|---:|---:|
| 기존 whole-span | 9 | 0 | 9 | 5 | 0.500 |
| A — IP 전체가 단일 계정일 때만 창 검사 | 14 | 0 | 4 | 5 | 0.778 |
| B — 창 안에서 단일 계정 | 16 | 0 | 2 | 5 | 0.889 |
| **C — IP·계정별로 먼저 나눈 뒤 창 검사 (채택)** | **17** | **0** | **1** | **5** | **0.944** |

- 라벨이 "판단 불가"인 계정 누락 시나리오 1건은 네 정책 모두 matrix에서 뺐다(TN으로 세지 않음).
- C의 남은 FN 1건은 두 계정이 같은 시각에 동률 burst를 만든 경우다. 어느 계정을 근거로 삼을지 근거가 없어 **일부러 탐지하지 않는다**(fail-closed). FN을 줄이려고 계정을 임의로 고르지 않았다.
- 승인된 인증 시험처럼 정상인 합성 시나리오 2건은 네 정책 모두 탐지했다. 이는 Pattern FP가 아니라 **운영상 오경보 후보**로 따로 집계했다.

C를 고른 이유: 계정이 누락된 행으로 임계값을 채우지 않으면서도, 같은 IP의 다른 계정 실패가 섞인 경우(공유 NAT 등)에도 burst를 잡는다.

### 5.2 결과를 소비하는 쪽의 계약

정책만 바꾸면 끝나지 않았다. [36.9E](brute_force_evidence_correlation_contract_36_9e.md)에서 실제 Case adapter에 창 기준 Evidence(5회/20초)를 넣자 IP 전체 feature(6회/70초)와 불일치한다며 `invalid_detection_contract`로 거부됐다. 또 기존 Brute→성공 상관관계는 **창 밖의** 70초 실패를 끝점으로 골랐다(70→80초).

| 대안 | 판단 | 이유 |
|---|---|---|
| A. IP 전체 feature를 창 값으로 덮어쓰기 | 거부 | Spray·Risk가 쓰는 6회/70초 통계를 잃음 |
| **B. Brute 전용 내부 Window Context** | **채택** | 전체 feature 보존, 창에 실제로 속한 이벤트·계정·경계를 검증 가능, 공개 schema 변경 없음 |
| C. Detection Evidence 숫자만 사용 | 부족 | 개수와 시간 범위만으로는 어떤 이벤트가 창에 속했는지 증명할 수 없음 |

상관관계 끝점은 "선택 창의 마지막 실패"로 정했다. 같은 IP·계정의 성공이 창 종료보다 **엄격히 뒤**이고 60초 이내여야 한다. 관계는 시간적 근접일 뿐 원인이나 계정 탈취를 뜻하지 않는다.

## 6. 무엇을 바꿨나

[36.9F](brute_force_sliding_window_production_remediation_36_9f.md)에서 Production에 연결했다.

- `select_brute_window_contexts()` — IP·계정별 정렬 후 two-pointer scan. 5회 이상, 양 끝 포함 60초 이하, 가장 이른 종료 창. naive timestamp와 계정 동률은 fail-closed
- `BruteWindowContext` — 창에 속한 실제 `NormalizedEvent`를 보유. `repr`은 항상 가림. 공개 결과·API에 넣지 않음
- `correlate_brute_force_to_success()`(`app/correlation/attack_chain.py`) — Brute 전용 경로만 창 종료를 끝점으로 사용. 일반 인증 전이와 Spray 상관관계는 기존 그대로
- `summarize_ip_failures()`와 Password Spray — **변경하지 않음**

[select_brute_window_contexts와 brute_force_detection_from_context](../app/detector/brute_force.py)는 선택 창과 근거 구성의 진입점이다. [detect_attacks_with_context, correlate_attacks, assess_risk_with_metadata](../app/analyzer/pipeline.py)를 따라가면 전체 IP 집계가 유지되는 지점과 선택 창의 소유권을 확인할 수 있다. [Case Adapter](../app/analyzer/incident_case_adapter.py)는 분석 결과와 근거의 일관성을 검증한다.

### 수정 중 실패한 시도

- 처음 작성한 테스트 2건은 naive timestamp를 썼거나 과거 동작을 현재 함수에 기대하는 구성 오류였다. 테스트를 aware 시간으로 고쳤고, 과거 whole-span 동작은 `detect_brute_force()` 직접 호출로 따로 고정했다.
- 기존 경계 평가의 `brute_above`는 6회/50초 전체 집합을 Evidence로 기대했다. 새 계약은 "가장 이른 조건 충족 창"(5회/40초)을 설명하므로 기대 Evidence를 바꿨다. 탐지 라벨은 바꾸지 않았다. 이 변경은 [36.9G §10](brute_window_post_remediation_closure_36_9g.md)에서 fixture 시각(0·10·…·50초)과 대조해 다시 확인했다.

## 7. 수정 이후 무엇을 검증했나

### 7.1 같은 데이터, 같은 기준의 전후 비교

| Corpus(모두 합성) | 수정 전 | 수정 후 |
|---|---|---|
| 36.9C 46개 시나리오 — Brute | TP 3 / FP 0 / FN 1 / TN 3 | TP 4 / FP 0 / FN 0 / TN 3 |
| 36.9D 24개 시나리오 | whole-span TP 9 / FN 9 | Production selector가 Candidate C(TP 17 / FN 1)와 24개 전부에서 탐지 여부·계정·창 경계 일치 |
| 다른 6개 탐지기 metric | — | 변화 없음 |
| 운영상 오경보 후보(36.9C) | 7건 | 7건(Brute 정상 재시도 1건 포함, 그대로 남음) |

24개 정책 비교의 whole-span TP/FP/FN/TN은 9/0/9/5, 후보 C는 17/0/1/5다. Recall은 50.0%와 94.4%다. 미결 1건은 계산에서 제외했고, 두 정책의 운영 맥락상 오경보 후보는 각각 2건이다. 별도의 46개 평가는 시나리오 × 주체 × 탐지기를 기준으로 양성 26, 음성 18, 미결 2다. 제품의 Brute는 4/0/0/3이다. 전체 7종에서 확정 패턴 FP·FN 0이지만 운영 맥락상 오경보 후보 7건이 남는다.

### 7.2 독립 재검증에서 나온 결함 — 세 번의 HOLD

수정 직후 "통과"로 끝내지 않고 별도 단계에서 소비자 경계를 다시 공격했다. 같은 합성 로그를 두 번 분석해서 한 실행의 근거를 다른 실행의 결과에 옮겨 붙이는 방식이다.

| 단계 | 발견 또는 조치 | 판정 |
|---|---|---|
| [36.9G](brute_window_post_remediation_closure_36_9g.md) | 다른 분석 실행의 Context를 값이 같은 다른 wrapper에 넣으면 Case가 생성됨 | HOLD |
| [R1](brute_window_run_ownership_remediation_36_9g_r1.md) | 실행마다 불투명한 `AnalysisRunOwner`를 만들고 Context·wrapper·상관관계에 결속 | 보완 |
| [R2](brute_window_context_ownership_closure_36_9g_r2.md) | 이미 결속된 결과에 **다른** Owner를 결속할 수 있음(한 방향만 막음) | HOLD |
| [R2-R1](analysis_owner_unique_binding_remediation_36_9g_r2_r1.md) | Owner가 직접 만든 결과 mapping에만 한 번 결속 | 보완 |
| [R2-R2](analysis_owner_independent_closure_36_9g_r2_r2.md) | 과거 실행 결과를 새 Owner의 빈 mapping에 **복사**하면 통과 | HOLD |
| [R2-R2-R1](trusted_analysis_provenance_boundary_remediation_36_9g_r2_r2_r1.md) | Detection → Correlation → Risk → 최종 결과를 단계별 실제 객체로 연결 | 보완 |
| [R2-R2-R2](trusted_analysis_provenance_independent_closure_36_9g_r2_r2_r2.md) | 독립 테스트 5개 및 관련 API/Live/Report 테스트 통과, 전체 3367 passed | 로컬 조건부 종결 |

이 보호는 같은 프로세스 안에서 **실수로** 근거가 섞이는 것을 막는 계약이다. 같은 프로세스에서 private 객체를 일부러 위조하는 코드에 대한 암호학적 인증은 아니다.

### 7.3 이전 재실행 기록 (2026-12-07, macOS, Python 3.12)

| 명령 | 결과 |
|---|---|
| `uv run python -m app.evaluation.brute_window_cli --format text` | 24개; whole-span TP 9 / FP 0 / FN 9 / TN 5, Candidate C TP 17 / FP 0 / FN 1 / TN 5, 운영상 오경보 후보 정책별 2 |
| `uv run python -m app.evaluation.detector_accuracy_cli --format text` | 46개; Brute TP 4 / FP 0 / FN 0 / TN 3 |
| 위 §2 재현 스크립트 | 수정 전 규칙 False, 현재 True(5회/20초), IP 전체 6회/70초 유지 |
| 36.9C–36.9G-R2-R2-R2 관련 테스트 11개 파일 | 119 passed |
| `uv run pytest -q` | 4380 passed, 2 warnings |

두 평가 CLI와 §2 스크립트는 포트폴리오 정리에서도 기준 main 6298f99848ae68bfaf4128ada393db8df3c2fd1e의 코드로 같은 결과를 재현했다. 위 119개 및 4380개 테스트 수치는 이전 실행 기록이다.

대표 테스트:

- `tests/test_brute_window_production_36_9f.py::test_late_noise_brute_window_is_detected_without_changing_full_ip_features`
- `tests/test_brute_window_production_36_9f.py::test_production_selector_matches_candidate_c_for_all_24_scenarios`
- `tests/test_brute_window_production_36_9f.py::test_password_spray_shared_whole_span_contract_is_unchanged`
- `tests/test_brute_window_contract_closure_36_9g.py::test_case_adapter_rejects_context_reused_from_another_analysis_run`
- `tests/test_analysis_owner_closure_36_9g_r2_r2.py::test_repacked_prior_analysis_results_do_not_gain_new_run_provenance`

### 7.4 실제 OpenSSH가 만든 로그로 한 보조 확인 (격리 실험실, 운영 아님)

공개 저장소에 아직 올리지 않은 로컬 연구 브랜치(G2-B)에 Ubuntu 24.04 게스트의 OpenSSH 9.6p1이 격리 network namespace와 테스트 계정 3개로 만든 17줄 로그가 있다(SHA-256 `7e606a4e…1959`). 과거 로컬 연구 기록은 대상 5개 중 Brute 2, Password Spray 1, Brute→성공 관계 1을 보고했다. 이번 정리에서는 게스트에서 로그를 새로 생성하거나 그 실험을 재실행하지 않았다. [G2 기록과 보존 정보](research_index.md)

다만 이 로그의 실패 5건은 모두 같은 1초 안에 있어서 수정 전 규칙도 탐지하는 형태다. 즉 **실제 sshd 출력 형식에서도 경로가 동작한다**는 확인일 뿐, late-noise 개선이 실제 데이터에서 효과가 있다는 근거는 아니다. 같은 실험에서 같은 초에 몰린 실패 중 어느 행이 성공 직전인지는 로그만으로 정할 수 없다는 관측 한계도 확인됐다.

## 8. 한계

- 모든 수치는 수십 개의 손으로 작성한 합성 시나리오에서 나왔다. FP 0이나 Recall 0.944를 운영 성능으로 일반화할 수 없다.
- 5회/60초는 표준값이 아니라 이 프로젝트의 조정 가능한 heuristic이다. NIST SP 800-63B-4는 인증 시도 제한을 다루지만 로그 탐지 임계값을 정하지 않고, MITRE ATT&CK는 행위를 설명할 뿐 시간창을 정하지 않는다([36.9F Research Basis](brute_force_sliding_window_production_remediation_36_9f.md), 출처 확인일 2026-10-30, 이번 정리에서 재확인하지 않음).
- 중복 행은 수집 중복인지 실제 시도인지 구분할 ID가 없어 제거하지 않는다. 이벤트 누락은 미탐으로 이어질 수 있다.
- 같은 IP는 같은 행위자를 뜻하지 않는다(NAT·공유 IP). 탐지는 조사할 관찰이며 계정 침해나 공격 성공을 뜻하지 않는다.
- 승인된 점검이나 정상 재시도도 같은 패턴을 만든다. 운영상 오경보 후보는 여전히 남아 있다.

## 9. 판단 지점 요약

| 판단 | 근거 기록 |
|---|---|
| 미탐을 발견한 단계에서 바로 고치지 않고 평가와 수정을 분리 | [36.9C](detector_accuracy_evaluation_36_9c.md) |
| Parser 문제와 Detector 문제를 먼저 분리 | [36.9D §4](brute_force_window_semantics_evaluation_36_9d.md) |
| 같은 corpus·같은 라벨로 네 정책을 비교하고, 동률은 FN을 감수하며 fail-closed | [36.9D §7–8](brute_force_window_semantics_evaluation_36_9d.md) |
| 공유 feature를 덮어쓰지 않고 Brute 전용 Context로 분리 | [36.9E §9](brute_force_evidence_correlation_contract_36_9e.md) |
| 상관관계 끝점을 창 밖 실패에서 창 종료로 바꿈 | [36.9E §10](brute_force_evidence_correlation_contract_36_9e.md) |
| 수정 후에도 독립 재검증으로 결함을 찾고, HOLD를 다른 결과로 상쇄하지 않음 | [36.9G](brute_window_post_remediation_closure_36_9g.md) 이후 R 단계 |
