import path from 'node:path';
import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  // 무설치 포터블 배포용 (npm run dist:portable)
  output: 'standalone',
  outputFileTracingRoot: path.resolve(),
  // 주의: outputFileTracingExcludes 에 './dist/**' 같은 패턴을 넣으면 node_modules/next/dist 까지 제외되어
  // 배포판이 기동 후 500 을 낸다. 불필요 파일(src, 개인 데이터 등)은 scripts/build-portable.ts 의 복사 필터가 제거한다.
  // next/image 를 쓰지 않으므로 OS 별 네이티브 바이너리(sharp)가 필요 없다 → 배포판이 Windows/macOS 공용
  images: { unoptimized: true },
  poweredByHeader: false,
  devIndicators: false,
};

export default nextConfig;
