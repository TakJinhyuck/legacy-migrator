import type { Metadata } from 'next';
import Link from 'next/link';
import './globals.css';

export const metadata: Metadata = {
  title: 'legacy-migrator — 레거시 전환 분석기',
  description: 'Java 1.6 + Oracle + MyBatis 3.0 → Spring Boot + MySQL 전환 설계 분석기 (로컬 전용)',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body className="min-h-screen font-sans">
        <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/90 backdrop-blur">
          <div className="mx-auto flex h-14 max-w-[1600px] items-center gap-3 px-6">
            <Link href="/" className="flex items-baseline gap-2">
              <span className="text-lg font-bold tracking-tight text-slate-900">legacy-migrator</span>
              <span className="hidden text-xs text-slate-500 sm:inline">Java 1.6 · Oracle · MyBatis 3.0 → Spring Boot · MySQL</span>
            </Link>
            <div className="ml-auto flex items-center gap-2">
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700"
                title="LLM 미연결 상태 — 정적 분석과 프롬프트 복사는 모두 동작합니다"
              >
                <span className="h-2 w-2 rounded-full bg-slate-400" />
                정적 분석 전용
              </span>
              <Link href="/settings" className="rounded-md px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900">
                설정
              </Link>
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-[1600px] px-6 py-6">{children}</main>
      </body>
    </html>
  );
}
