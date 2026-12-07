# 연구 인덱스

[문서 지도](index.md)는 단계별 원본 기록을 유지한다. 이 인덱스는 포트폴리오 사례와 보류 결정을 연결한다.

## Password Spray

**CONTRACT_AMBIGUOUS · 현행 정책 유지.** 동일 IP의 4계정 실패가 15초 안에 있으면 탐지되고, 같은 IP에서 70초 시점에 실패를 한 건 추가하면 탐지되지 않는다. [탐지기](../app/detector/password_spray.py)는 IP별 전체 실패 span을 사용한다. 분석 배치 안에 부분 패턴이 한 번이라도 존재하는지와 현재 활성 구간을 판정하는 것은 서로 다른 요구이며 후자는 현재 판단 기준이 아니다.

Sliding Window를 연결하면 선택 창 밖의 실패가 기존 correlation에서 성공과 결합할 수 있다. Case Adapter는 기존 전체 feature와 불일치한 창 evidence를 거부하고 Risk는 탐지와 전체 feature를 함께 평가한다. Report의 실패 수·대상 계정 수·시간 폭에도 같은 의미를 전달해야 한다. 중복 수집, 공유 IP와 중첩 경보의 처리 역시 결정이 필요하다. 합성 재현과 소비자 테스트로 확인했으며 운영 오류율은 알 수 없다. [소비자 검증](password_spray_consumer_boundary_validation_36_10b_r2.md) · [통합 보류 근거](password_spray_consumer_integration_security_gate_36_10b_r4.md)

## 독립 연구

아래 커밋은 로컬 ref와 독립 감사의 Git bundle에 보존돼 있다. 보유한 저장소에서 git show에 표의 커밋과 파일을 지정해 읽을 수 있다. 별도 로컬 사본의 SHA-256은 e1761d26a02ea0b5619eed354bdee4876677f4db62e1a60d986b621da9c9a43c이며 백업과 원본은 같은 장치에 있다.

| 연구와 ref | 문제·결과·범위 | 원본과 상태 |
| --- | --- | --- |
| G2-B · research/g2b-real-ssh-validation · 007b4ab | 통제한 게스트에서 실제 sshd가 생성한 journal 17행 발췌. 보존 파일 SHA-256은 기록의 7e606a4e41623aaf9f2f81f7ba7130a3121165743f17c1fd528df9f698101959와 일치한다. 전체 journal과 독립 환경 재실행은 미검증. | experiments/g2b/README.md · 미병합, 보존 |
| G2-C1 · research/g2c1-provenance-experiment · 3b0147d | 내용 해시와 시각만으로 동일 원문·동시각 이벤트의 행을 유일하게 결정할 수 없다. 실행 범위 identity map과 다중 참조를 실험했다. 기록상 사건 타임라인 3행 중 1행의 원문 귀속은 미확정이다. | experiments/g2c1/README.md 및 results.json · 미병합, 보존 |
| G2-C2 · feat/g2c2-case-report-consistency · 6a62c2e | 화면에는 있는 사건과 타임라인이 HTML 보고서에서 누락되는 문제의 연구 구현. 원문 귀속 실험과 별개이며 이번 작업에서 실제 UI를 재검증하지 않았다. | experiments/g2c2/README.md · 병합 보류 |
| REV · research/ssh-response-effect-verification · 6b1b4a3 | 명령 성공, 실제 차단, 원인, 복구를 각각 관측했다. 강화 연결·상태 기준선 대비 기록상 원인 판정 21/27→27/27. 실제 복구 6/9→9/9에는 자동 복구 동작 추가가 포함된다. | experiments/rev/README.md 및 results/run.json · 독립 연구 유지, 커널 재실행 미완료 |
| DDR · feat/dual-decision-resolution · db986d3 및 7d153a2 | 외부 AI와 분석가 판단을 수동 반입해 실행 근거에 대조한다. 제품의 자동 AI 추론 기능은 이 연구에 포함되지 않는다. | experiments/ddr/README.md · 병합 보류 |
| G2-A · research/g2a-decision-dependency-baseline · 9d61412 | 판단 의존 근거가 달라졌을 때 재검증하는 Python 기준선. 후속 연구의 출발점으로 보존한다. | experiments/g2a/README.md · 미병합 |
| VLA-0 · research/vla-0-vercel-request-adaptation · 8df5e3b | Vercel 요청 레코드 변환 범위를 조사했다. 배포 및 운영 검증 근거로 사용하지 않는다. | docs/vla_0_vercel_request_adaptation.md · 미병합 |

## Main의 검증과 기각 기록

- [Brute Force 대표 사례](case_study_brute_force_window.md) · 부분 창과 same-run evidence 검증은 main 반영. 운영 정확도 미측정.
- [탐지 평가](detector_accuracy_evaluation_36_9c.md) · 합성 라벨에 대한 회귀. [문서 지도](index.md)의 로그 호환성 항목에서 Path Traversal, OpenSSH와 웹 access 등 후속 연구의 입력 경계를 확인할 수 있다.
- [로컬 LLM acquisition](local_llm_acquisition_environment_33_3f.md) · 격리·공급망·자원·저장소 gate에서 보류한 기록. 입증된 성공 inference 없음.
- [Embedding 통합 판단](local_embedding_retrieval_pilot_33_2b.md) · production 통합 NO_GO. [결정적 근거 도움말](local_investigation_guidance_33_4.md)은 main의 별도 경로다.
- [로컬 onedir 실험](pyinstaller_onedir_feasibility_36_15b.md) · macOS arm64 prototype. 공급망 검증과 일반 배포는 INSTALL_HOLD.
