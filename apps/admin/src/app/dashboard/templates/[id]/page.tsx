import { notFound } from 'next/navigation';
import { serverFetch } from '@/lib/api';
import { TemplateDetailClient } from './_components';
import { errorOf, type DocumentTemplate, type RenderedDocument } from '../_shared';

export default async function TemplateDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [res, docs] = await Promise.all([
    serverFetch(`/document-templates/${encodeURIComponent(id)}`),
    serverFetch(`/document-templates/rendered?templateId=${encodeURIComponent(id)}`),
  ]);
  if (res.status === 404) notFound();
  if (!res.ok) throw new Error(await errorOf(res));
  if (!docs.ok) throw new Error(await errorOf(docs));
  const template = (await res.json()) as DocumentTemplate;
  const { documents } = (await docs.json()) as { documents: RenderedDocument[] };

  return <TemplateDetailClient template={template} documents={documents} />;
}
