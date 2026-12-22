import type { Metadata } from 'next';
import Link from 'next/link';
import { StatusBar } from '@/components/StatusBar';
import './globals.css';

export const metadata: Metadata = {
  title: 'legacy-migrator — 레거시 전환 분석기',
  description: 'Java 1.6 + Oracle + MyBatis 3.0 → Spring Boot + MySQL 전환 설계 분석기 (로컬 전용)',
  icons: { icon: '/favicon.svg' },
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
            <nav className="ml-4 flex items-center gap-1 text-sm">
              <Link href="/" className="rounded-md px-3 py-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900">
                대시보드
              </Link>
              <Link href="/migration" className="rounded-md px-3 py-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900">
                프로젝트 이관
              </Link>
              <Link href="/verification" className="rounded-md px-3 py-1.5 text-slate-600 hover:bg-slate-100 hover:text-slate-900">
                통합 테스트
              </Link>
            </nav>
            <StatusBar />
          </div>
        </header>
        <main className="mx-auto max-w-[1600px] px-6 py-6">{children}</main>
      </body>
    </html>
  );
}
