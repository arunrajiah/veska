import { apiFetch } from '@/lib/api.js';
import { AccountingClient, type Setup } from './_components.js';

export default async function AccountingPage() {
  let setup: Setup | null = null;
  try {
    setup = await apiFetch<Setup>('/api/v1/finance/accounts', '');
  } catch {
    setup = null;
  }
  if (!setup) return <p className="px-8 py-8 text-sm text-gray-500">The books could not be loaded. You may not have access to finance.</p>;
  return <AccountingClient setup={setup} />;
}
