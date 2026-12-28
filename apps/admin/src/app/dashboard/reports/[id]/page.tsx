import { notFound } from 'next/navigation';
import { serverFetch } from '@/lib/api';
import { errorOf, type SavedReport } from '../_shared';
import { ReportDetailClient } from './_components';

export default async function ReportDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const res = await serverFetch(`/reports/saved/${encodeURIComponent(id)}`);
  if (res.status === 404) notFound();
  if (!res.ok) throw new Error(await errorOf(res));

  return <ReportDetailClient report={(await res.json()) as SavedReport} />;
}
