import { Dashboard } from '@/components/Dashboard';
import { toDashboardData } from '@/lib/analyzer/dashboard';
import { loadLatestScan } from '@/lib/store/scanStore';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const scan = await loadLatestScan();
  return <Dashboard initial={scan ? toDashboardData(scan) : null} defaultRoot="./fixtures/sample-legacy" />;
}
