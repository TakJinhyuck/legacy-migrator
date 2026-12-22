# standard-b (가상 회사 표준 v2 — 개정본)

실제 회사 표준이 아닙니다. standard-a 이후 표준이 바뀐 상황을 시험합니다.
- 공통 응답이 CommonResponse 로 바뀜 (standard-a 의 ApiResponse 규칙과 충돌)
- TextUtils.isBlank 는 String.isBlank() 기반 → 레거시 trim 계약과 U+2003 에서 결과가 다름 (자동 치환 차단 대상)
