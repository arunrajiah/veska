import Link from 'next/link';
import { load, loadPeople } from '../../service-desk/_load';
import { ArticleDetailClient } from './_components.js';
import type { Article, KBCategory } from '../page.js';

export default async function KBArticlePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [{ data: article, error, status }, categories, people] = await Promise.all([
    load<Article>(`/kb/articles/${encodeURIComponent(id)}`),
    load<KBCategory[]>('/kb/categories'),
    loadPeople(),
  ]);

  if (!article) {
    return (
      <div className="px-8 py-8 max-w-4xl">
        <Link href="/dashboard/kb" className="text-xs text-gray-400 hover:text-gray-700">
          ← Knowledge Base
        </Link>
        <p className="text-gray-500 text-sm mt-4">{status === 404 ? 'Article not found.' : error}</p>
      </div>
    );
  }

  return <ArticleDetailClient article={article} categories={categories.data ?? []} people={people} />;
}
