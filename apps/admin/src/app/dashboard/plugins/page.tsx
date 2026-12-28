import { apiFetch } from '@/lib/api.js';
import { PluginsClient, type PluginList } from './_components.js';

export default async function PluginsPage() {
  let list: PluginList = { plugins: [], redirectUri: '' };
  let failed = false;
  try {
    list = await apiFetch<PluginList>('/api/v1/plugins', '');
  } catch {
    failed = true;
  }
  return <PluginsClient initial={list} failed={failed} />;
}
