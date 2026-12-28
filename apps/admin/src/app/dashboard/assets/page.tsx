import { serverFetch } from '@/lib/api';
import { AssetsPageClient } from './_components';
import { errorOf, type Asset } from './_shared';

export default async function AssetsPage() {
  const res = await serverFetch('/assets').catch(() => null);
  if (!res?.ok) {
    return (
      <AssetsPageClient
        assets={[]}
        loadError={res ? await errorOf(res) : 'Assets could not be loaded.'}
      />
    );
  }
  const { assets } = (await res.json()) as { assets: Asset[] };

  return <AssetsPageClient assets={assets} loadError="" />;
}
