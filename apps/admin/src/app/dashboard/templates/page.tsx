import { serverFetch } from '@/lib/api';
import { TemplatesClient } from './_components';
import { errorOf, type DocumentTemplate } from './_shared';

export default async function TemplatesPage() {
  const res = await serverFetch('/document-templates').catch(() => null);
  if (!res?.ok) {
    return (
      <TemplatesClient
        templates={[]}
        loadError={res ? await errorOf(res) : 'Templates could not be loaded.'}
      />
    );
  }
  const { templates } = (await res.json()) as { templates: DocumentTemplate[] };

  return <TemplatesClient templates={templates} loadError="" />;
}
