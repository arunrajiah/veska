import { serverFetch } from '@/lib/api.js';
import { SettingsClient, type TenantSettings } from './_components.js';


async function fetchSettings(): Promise<TenantSettings> {
  try {
    const res = await serverFetch(`/api/v1/tenant-settings`, {
      headers: {
        'x-tenant-id': process.env.NEXT_PUBLIC_TENANT_ID ?? 'demo-tenant',
        'Content-Type': 'application/json',
      },
      cache: 'no-store',
    });
    if (!res.ok) return {};
    return await res.json();
  } catch {
    return {};
  }
}

export default async function SettingsPage() {
  const settings = await fetchSettings();
  return <SettingsClient initialSettings={settings} />;
}
