import { serverFetch } from '@/lib/api';
import { errorOf, type SavedReport } from '../_shared';
import { ReportBuilderClient } from './_components';

export default async function ReportBuilderPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string }>;
}) {
  const { id } = await searchParams;
  const res = await serverFetch('/reports/saved').catch(() => null);
  // Reports made on the reports page have figures instead of fields, and are edited there.
  const savedReports = res?.ok
    ? ((await res.json()) as SavedReport[]).filter((r) => Array.isArray(r.config?.fields))
    : [];
  const loadError = res?.ok ? '' : res ? await errorOf(res) : 'Saved reports could not be loaded.';

  return (
    <ReportBuilderClient
      initialSavedReports={savedReports}
      loadError={loadError}
      {...(id !== undefined && { openId: id })}
    />
  );
}
