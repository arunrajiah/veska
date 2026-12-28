import { apiFetch } from '@/lib/api.js';
import { BankClient, type Account } from './_components.js';

export default async function BankPage() {
  let setup: { accounts: Account[]; defaultCurrency: string } | null = null;
  try {
    setup = await apiFetch<{ accounts: Account[]; defaultCurrency: string }>('/api/v1/finance/accounts', '');
  } catch {
    setup = null;
  }
  if (!setup) return <p className="px-8 py-8 text-sm text-gray-500">The bank page could not be loaded. You may not have access to finance.</p>;
  return <BankClient ledger={setup.accounts} defaultCurrency={setup.defaultCurrency} />;
}
