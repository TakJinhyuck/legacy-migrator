/**
 * 로컬 API 보호: 로컬 도구가 웹페이지의 교차 출처 요청(CSRF)이나 DNS 리바인딩으로 악용되지 않도록
 * 변경 요청의 Host/Origin 을 검사한다. (토큰·설정 변경, 호출 비용 발생 API 에 적용)
 */
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

function hostnameOf(hostHeader: string): string {
  // "127.0.0.1:3456", "[::1]:3456"
  if (hostHeader.startsWith('[')) return hostHeader.slice(0, hostHeader.indexOf(']') + 1);
  return hostHeader.split(':')[0];
}

export interface GuardResult {
  ok: boolean;
  message?: string;
}

export function checkLocalRequest(req: Pick<Request, 'headers'>, extraAllowedHosts: string[] = []): GuardResult {
  const host = req.headers.get('host') ?? '';
  const hn = hostnameOf(host).toLowerCase();
  if (!LOCAL_HOSTS.has(hn) && !extraAllowedHosts.map((h) => h.toLowerCase()).includes(hn)) {
    return { ok: false, message: '허용되지 않은 호스트로 접근했습니다. 이 도구는 127.0.0.1 에서만 사용할 수 있습니다.' };
  }
  const origin = req.headers.get('origin');
  if (origin && origin !== 'null') {
    let o: URL;
    try {
      o = new URL(origin);
    } catch {
      return { ok: false, message: '잘못된 Origin 입니다.' };
    }
    if (o.host.toLowerCase() !== host.toLowerCase()) return { ok: false, message: '다른 출처에서 온 요청은 허용되지 않습니다.' };
  } else if (origin === 'null') {
    return { ok: false, message: '출처를 확인할 수 없는 요청은 허용되지 않습니다.' };
  }
  const site = req.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none') return { ok: false, message: '다른 사이트에서 온 요청은 허용되지 않습니다.' };
  return { ok: true };
}
