'use client';

import { useSyncExternalStore } from 'react';

const subscribe = () => () => {};

/**
 * 날짜를 브라우저 로캘/시간대로 표시한다.
 * 서버(Node)와 브라우저의 toLocaleString 결과(시간대·ICU 데이터)가 달라
 * 하이드레이션 불일치가 생기므로, SSR·하이드레이션 중에는 ISO 문자열 기반의
 * 고정 값을 렌더하고 클라이언트에서만 로캘 포맷으로 바꾼다.
 */
export function LocalTime({ value }: { value: string | number | Date }) {
  const date = new Date(value);
  const iso = Number.isNaN(date.getTime()) ? '' : date.toISOString();
  const isClient = useSyncExternalStore(subscribe, () => true, () => false);
  return (
    <time dateTime={iso} suppressHydrationWarning>
      {isClient ? date.toLocaleString('ko-KR') : iso.slice(0, 19).replace('T', ' ')}
    </time>
  );
}
