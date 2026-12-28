import { apiFetch } from '@/lib/api.js';
import { WebhookSettingsClient, type WebhookEndpoint } from './_components.js';
import { errorText } from '../_errors.js';

export default async function WebhookSettingsPage() {
  let endpoints: WebhookEndpoint[] = [];
  let loadError = '';
  try {
    endpoints = (await apiFetch<{ endpoints: WebhookEndpoint[] }>('/api/v1/webhooks/endpoints', ''))
      .endpoints;
  } catch (err) {
    loadError = errorText(err, 'Could not load webhooks.');
  }

  return <WebhookSettingsClient endpoints={endpoints} loadError={loadError} />;
}
