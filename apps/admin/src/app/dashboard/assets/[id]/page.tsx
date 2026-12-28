import { notFound } from 'next/navigation';
import { serverFetch } from '@/lib/api';
import { AssetDetailClient } from './_components';
import { errorOf, type Asset } from '../_shared';

export default async function AssetDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const res = await serverFetch(`/assets/${encodeURIComponent(id)}`);
  if (res.status === 404) notFound();
  if (!res.ok) throw new Error(await errorOf(res));
  const asset = (await res.json()) as Asset;

  return <AssetDetailClient asset={asset} />;
}
