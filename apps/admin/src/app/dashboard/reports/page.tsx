import { serverFetch } from '@/lib/api.js';
import { ReportsClient } from './_components.js';


interface Report {
  id: string;
  name: string;
  entityType: string;
  description?: string;
  createdAt?: string;
  config?: Record<string, unknown>;
}

export default async function ReportsPage() {
  let reports: Report[] = [];

  try {
    const res = await serverFetch(`/api/v1/reports/saved`, {
      cache: 'no-store',
      headers: { 'x-tenant-id': process.env.NEXT_PUBLIC_TENANT_ID ?? 'demo-tenant' },
    });
    if (res.ok) {
      const json = (await res.json()) as Report[] | { results?: Report[]; data?: Report[] };
      reports = Array.isArray(json)
        ? json
        : ((json as { results?: Report[] }).results ?? (json as { data?: Report[] }).data ?? []);
    }
  } catch {
    // fall through
  }

  return <ReportsClient reports={reports} />;
}
