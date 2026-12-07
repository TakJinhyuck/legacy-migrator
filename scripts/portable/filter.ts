/** standalone 을 배포 폴더로 복사할 때 제외할 경로 (standalone 루트 기준 POSIX 상대 경로) */
export function shouldExclude(rel: string): boolean {
  const parts = rel.split('/');
  const top = parts[0];
  const base = parts[parts.length - 1].toLowerCase();
  if (top === 'src') return true; // 컴파일 결과만 있으면 되고 원본 소스는 불필요
  if (['workspace', '.git', '.claude', 'tests', 'dist', 'scripts', 'fixtures'].includes(top)) return true;
  if (base === '.env' || base.startsWith('.env.')) return true;
  if (!parts.includes('node_modules') && ['settings.json', 'usage.json'].includes(base)) return true;
  if (/\.(log|tmp)$/.test(base)) return true;
  // next/image 를 쓰지 않으므로 OS 별 네이티브 바이너리를 빼서 Windows/macOS 공용으로 만든다
  if (parts[0] === 'node_modules' && ['sharp', '@img', '@emnapi'].includes(parts[1] ?? '')) return true;
  return false;
}
