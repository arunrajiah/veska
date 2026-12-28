import { apiFetch } from '@/lib/api.js';
import { SettingsClient, type TenantSettings } from './_components.js';
import { errorText } from './_errors.js';

export default async function SettingsPage() {
  let settings: TenantSettings;
  try {
    settings = await apiFetch<TenantSettings>('/api/v1/tenant-settings', '');
  } catch (err) {
    // An empty form here would overwrite the real settings on save.
    return (
      <div className="px-8 py-8">
        <p className="rounded-lg bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
          {errorText(err, 'Could not load settings.')}
        </p>
      </div>
    );
  }
  return <SettingsClient initialSettings={settings} />;
}
