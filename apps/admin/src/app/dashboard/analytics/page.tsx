import { serverFetch } from '@/lib/api';
import { AnalyticsClient, type AnalyticsSummary } from './_components';

export default async function AnalyticsPage() {
  const res = await serverFetch('/analytics/summary').catch(() => null);
  const summary = res?.ok ? ((await res.json()) as AnalyticsSummary) : null;

  return <AnalyticsClient summary={summary} />;
}
