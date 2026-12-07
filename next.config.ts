import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // 무설치 포터블 배포용 (Phase 3: npm run dist:portable)
  output: 'standalone',
  outputFileTracingRoot: path.resolve(),
  poweredByHeader: false,
  // 로컬 전용 도구: 개발 표시줄 최소화
  devIndicators: false,
};

export default nextConfig;
