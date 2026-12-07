# 분석과 조사 아키텍처

아래 경로는 main의 로컬 소스 실행 기준이다. 입력 품질, 탐지, 관계, 위험 평가, 화면의 검토 상태를 각각 다른 결과로 읽는다.

~~~mermaid
flowchart LR
    A[로컬 파일 또는 텍스트] --> B[입력 검증과 제한된 staging]
    B --> C[파싱과 UTC 정규화]
    C --> D[IP별 그룹과 결정적 탐지]
    D --> E[IP별 관계와 전체 로그 관계]
    E --> F[위험 및 confidence]
    F --> G[조사 사례와 제한된 projection]
    G --> H[검토 큐와 활동 흐름]
    G --> I[대상별 HTML 보고서]
~~~

| 단계 | 구현과 계약 |
| --- | --- |
| 진입 | [app.local_web](../app/local_web.py)가 loopback에서 [FastAPI](../app/api.py)의 조사 경로와 정적 UI를 실행한다. 예시, 파일, 텍스트와 별도 Linux Audit 경로가 있다. 실시간 수집은 지원 형식과 수집 모드가 더 좁다. [지원 범위](../SUPPORT.md) |
| 입력 신뢰 경계 | [local_investigation_api](../app/local_investigation_api.py)의 create_local_endpoint와 create_local_text_endpoint가 요청 범위와 본문을 제한한다. 호환되지 않는 입력은 품질 진단이나 오류로 처리된다. 제한된 임시 입력과 분석 worker를 이용하며 오류에 원문과 내부 경로를 노출하지 않는다. |
| 정규화 | [pipeline.load_normalized_logs와 group_logs_by_ip](../app/analyzer/pipeline.py)가 source별 파서를 불러 공통 NormalizedEvent를 정규화하고 IP별로 묶는다. 지원 timestamp는 시간대가 있는 값으로 해석한다. IP가 없는 이벤트는 IP별 주체에서 제외된다. |
| 탐지와 evidence | detect_attacks_with_context가 정규화 이벤트와 집계 feature에 결정적 탐지기를 적용한다. [Brute selector](../app/detector/brute_force.py)의 select_brute_window_contexts가 선택한 동일 IP·계정 실패 집합은 AnalysisRunOwner에 결속된다. brute_force_detection_from_context가 선택 건수와 시간 범위를 기록한다. |
| 관계와 위험 | pipeline.correlate_attacks가 지원 시간·식별 조건을 검사한다. results와 global_correlation은 별도이며 전체 관계를 각 IP의 위험에 자동 합산하지 않는다. assess_risk_with_metadata가 [위험 평가](../app/analyzer/risk.py)에 탐지·관계·feature와 계정 맥락을 전달한다. 위험도와 confidence는 별도 값이다. |
| 조사와 출력 | [Incident Case Adapter](../app/analyzer/incident_case_adapter.py)가 신뢰 가능한 관찰을 사례 입력으로 변환한다. [공개 보고서 projection](../app/analyzer/report_projection.py)은 공유 필드를 제한하고 [HTML renderer](../app/analyzer/html_report.py)에 전달한다. [frontend](../frontend/index.html)의 검토 상태는 분석 자체를 변경하지 않는다. |

대표 fixture에서는 동일 IP·계정의 실패 5건이 20초 안에 있고 70초에 1건이 추가된다. 전체 feature는 6건/70초, 탐지 근거는 5건/20초다. 성공 로그가 입력에 있다면 지원 조건을 만족하는 경우에만 시간 관계가 추가된다. 탐지와 시간 관계만으로 계정 탈취를 확정할 수 없다. [실행 예와 근거 검증](case_study_brute_force_window.md)

실행 내부의 이벤트 결속과 원문 행의 일대일 귀속은 다른 문제다. 원문 행 추적의 실험적 구현은 G2-C1이며, 사건 전체를 로컬 HTML에 싣는 G2-C2도 미병합이다. 과거 Brute 규칙은 전체 span을 검사했다. Gemini helper는 호출 경로 밖에 있으며 DDR의 외부 판단 반입도 미병합이다. [연구 인덱스](research_index.md) · [개인정보 경계](public_analysis_privacy.md) · [설치 및 운영 제한](../SUPPORT.md)
