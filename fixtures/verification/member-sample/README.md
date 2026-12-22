# 통합 테스트 샘플 (합성 자료)

이 폴더의 응답·요청·데이터는 모두 **가짜**입니다. 실제 회사 데이터·운영 서버·운영 DB·결제·메일·문자 발송과 무관합니다.

- `cases.json` — 원본·대상 응답 쌍 6개 (기대: 일치 2 / 불일치 2 / 실행 오류 1 / 검증 보류 1)
- `candidate-fixed.json` — 재실행 시연용 수정 응답 (MEMBER-001)
- `mappings.json` — 업무 매핑 → 원본·대상 URL (근거 링크는 `fixtures/migration/member-legacy`, `member-cloud` 스캔으로 계산)
- `targets.json` — 가짜 대상 송신기 등록 (네트워크 사용 안 함)
