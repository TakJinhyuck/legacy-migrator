/** 개발용 CLI: npm run scan -- [폴더경로] → 스캔 요약 출력 */
import { resolveScanRoot } from '../src/lib/paths';
import { scanProject } from '../src/lib/scanner';

async function main() {
  const root = resolveScanRoot(process.argv[2] ?? './fixtures/sample-legacy');
  const r = await scanProject(root);
  console.log(JSON.stringify(r.summary, null, 2));
  for (const a of r.apis) {
    console.log(
      `[${a.difficulty}] ${a.title}  → ${a.statements.join(', ') || '(쿼리 없음)'}  FC:${a.functionNames.join(',')}  ${a.recommendations.join('/')}  미연결:${a.unresolvedCount}`,
    );
  }
  for (const s of r.sqlUnits) console.log(`[${s.difficulty}] (미연결 SQL) ${s.title}`);
  for (const f of r.functions) console.log(`${f.name} x${f.callCount}  ${f.statements.join(', ')}`);
  for (const s of r.skipped) console.log(`제외: ${s.file} — ${s.reason}`);
  for (const st of r.statements) {
    console.log(
      `${st.key} [${st.difficulty} ${st.difficultyScore}] ${st.recommendation} | tables=${st.tables
        .map((t) => t.table + ':' + t.crud.join(''))
        .join(' ')} | params=${st.params.map((p) => p.kind + p.name).join(',')} | cond=${st.conditionKeys.join(',')} | oracle=${st.oracle
        .map((o) => o.label + '@' + o.line)
        .join(',')}`,
    );
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
