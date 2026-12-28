import { notFound } from 'next/navigation';
import { serverFetch } from '@/lib/api';
import { ContractDetailPageClient } from './_components';
import { errorOf, type Contract, type ContractEvent } from '../_shared';

export default async function ContractDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const res = await serverFetch(`/contracts/${encodeURIComponent(id)}`);
  if (res.status === 404) notFound();
  if (!res.ok) throw new Error(await errorOf(res));
  const { events, ...contract } = (await res.json()) as Contract & { events: ContractEvent[] };

  return <ContractDetailPageClient contract={contract} events={events} />;
}
