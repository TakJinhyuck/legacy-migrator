/** 화면용 실행 요약 — 파일 전문(recipes.outputs)은 빼고 미리보기 API 에서 따로 준다 */
import type { MigrationRun } from '../pipeline';

export function runSummary(run: MigrationRun) {
  const { recipes, ...rest } = run;
  return {
    ...rest,
    recipes: { records: recipes.records, patches: recipes.patches.map((p) => ({ group: p.group, file: p.file, changes: p.changes })) },
    gradle: { ...run.gradle, files: run.gradle.files.map((f) => ({ path: f.path, size: f.content.length })) },
    jpa: { ...run.jpa, files: run.jpa.files.map((f) => ({ id: f.id, path: f.path, kind: f.kind, status: f.status })) },
  };
}
