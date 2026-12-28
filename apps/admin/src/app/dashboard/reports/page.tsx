import { serverFetch } from '@/lib/api';
import { ReportsClient } from './_components';
import { errorOf, type SavedReport } from './_shared';

export default async function ReportsPage() {
  const res = await serverFetch('/reports/saved').catch(() => null);
  const reports = res?.ok ? ((await res.json()) as SavedReport[]) : [];
  const loadError = res?.ok ? '' : res ? await errorOf(res) : 'The reports could not be loaded.';

  return <ReportsClient reports={reports} loadError={loadError} />;
}
