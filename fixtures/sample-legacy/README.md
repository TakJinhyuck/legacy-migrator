# sample-legacy (가상 샘플)

`legacy-migrator` 개발·테스트용 **가상** Java 1.6 + Oracle + MyBatis 3.0 소스입니다.
실제 사내 소스가 아니며, 정적 스캐너 탐지 대상(`FC_*`, Oracle 전용 문법, `<selectKey>`,
`CALLABLE`, `${}` 등)을 빠짐없이 한 번 이상 포함하도록 작성되었습니다.

함정 케이스(탐지되면 안 되는 것):
- 주석 안의 `FC_COMMENTED_OUT(...)`, `FC_LINE_COMMENT(...)`
- 문자열 리터럴 안의 `FC_IN_STRING(...)`, Java 문자열 안의 `FC_NOT_A_FUNCTION(...)`
- iBatis 2.x `sqlmap/LegacyBoard.xml` (스캔 제외 대상)
