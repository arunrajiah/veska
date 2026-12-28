import { serverFetch } from '@/lib/api';
import { ContractsPageClient } from './_components';
import { errorOf, type Contract } from './_shared';

export default async function ContractsPage() {
  const res = await serverFetch('/contracts').catch(() => null);
  if (!res?.ok) {
    return (
      <ContractsPageClient
        contracts={[]}
        loadError={res ? await errorOf(res) : 'Contracts could not be loaded.'}
      />
    );
  }
  const contracts = (await res.json()) as Contract[];

  return <ContractsPageClient contracts={contracts} loadError="" />;
}
