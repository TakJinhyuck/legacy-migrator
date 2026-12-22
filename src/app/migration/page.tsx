import path from 'node:path';
import { existsSync } from 'node:fs';
import { MigrationWorkbench } from '@/components/MigrationWorkbench';

export const dynamic = 'force-dynamic';

export default function MigrationPage() {
  // 합성 fixture 가 있으면 시연용 기본값으로 채운다 (실제 회사 프로젝트 경로가 아님)
  const fx = path.join(process.cwd(), 'fixtures', 'migration');
  const has = existsSync(fx);
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold text-slate-900">프로젝트 이관</h1>
        <p className="text-sm text-slate-500">Spring·JEUS 원본 → Spring Boot·Gradle 클라우드 — 전체 분석, 누락·충돌, 변경안, 전후 검증, 공통 함수·회사 표준, 내보내기</p>
      </div>
      <MigrationWorkbench defaults={{ legacy: has ? './fixtures/migration/member-legacy' : '', target: has ? './fixtures/migration/member-cloud' : '' }} />
    </div>
  );
}
