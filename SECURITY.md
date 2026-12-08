# 보안 취약점 신고

## 지원 범위

Security Log Workbench의 로컬 source checkout에서 발견한 취약점은 유지보수 담당자에게 비공개로 알려 주세요. 지원 기간이나 응답 SLA는 아직 약속하지 않습니다. v0.1.0~v0.4.0의 검증 이력은 [릴리스 기록](docs/index.md#릴리스-및-설치-기록)에 보존합니다.

민감한 취약점 재현에 실제 로그, 계정, credential, token, cookie, 개인정보, 비공개 경로나 raw analysis 결과를 사용하지 말고 저장소의 합성 fixture를 사용해 주세요. 그런 자료를 공개 issue나 공개 댓글에 올리지 마세요.

GitHub Private vulnerability reporting의 **Security → Report a vulnerability**는 공개 저장소용 기능입니다. 현재 PRIVATE 저장소의 민감한 신고는 세부 자료를 공유하기 전에 저장소 접근을 제공한 유지보수 담당자에게 비공개 전달 방법을 확인해 주세요. 공개 Issue나 댓글에 실제 로그·credential·개인정보·비공개 재현 정보를 게시하지 마세요. 이메일 주소나 응답 SLA는 제공하지 않는다.

실제 로그 업로드 endpoint를 public internet에 노출하지 마세요. 로컬 전용 사용, 권한·격리 없는 hosted 배포 금지, 디버그 traceback·raw result 공유 금지, 개인정보 안전 projection과 보고서의 민감도 주의사항은 [README](README.md)와 [공개 경계 문서](docs/public_analysis_privacy.md)를 따릅니다.

이 문서는 암호화, 메모리 안전 삭제, 다중 tenant 격리 또는 규정 준수를 보장하지 않습니다.
