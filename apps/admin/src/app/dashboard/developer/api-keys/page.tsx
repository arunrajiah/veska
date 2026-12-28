import { apiFetch } from '@/lib/api.js';
import { ApiKeysClient, type ApiKey } from './_components.js';
import { errorText } from '../../settings/_errors.js';

export default async function ApiKeysPage() {
  let keys: ApiKey[] = [];
  let loadError = '';
  try {
    keys = (await apiFetch<{ keys: ApiKey[] }>('/api/v1/api-keys', '')).keys;
  } catch (err) {
    loadError = errorText(err, 'Could not load API keys.');
  }

  return <ApiKeysClient apiKeys={keys} loadError={loadError} />;
}
