import { serverFetch } from '@/lib/api.js';
import { ReportBuilderClient } from './_components.js';


interface SavedReport {
  id: string;
  name: string;
  description?: string;
  config?: Record<string, unknown>;
  createdAt?: string;
}

export default async function ReportBuilderPage() {
  let savedReports: SavedReport[] = [];

  try {
    const res = await serverFetch(`/api/v1/reports/saved`, {
      cache: 'no-store',
      headers: { 'x-tenant-id': process.env.NEXT_PUBLIC_TENANT_ID ?? 'demo-tenant' },
    });
    if (res.ok) {
      const json = (await res.json()) as SavedReport[] | { results?: SavedReport[] };
      savedReports = Array.isArray(json) ? json : (json.results ?? []);
    }
  } catch {
    // fall through
  }

  return <ReportBuilderClient initialSavedReports={savedReports} />;
}
