import { load, loadPeople } from '../service-desk/_load';
import { KBPageClient } from './_components';

export interface Article {
  id: string;
  title: string;
  content: string;
  excerpt: string | null;
  categoryId: string | null;
  categoryName: string | null;
  status: 'draft' | 'published' | 'archived';
  authorId: string | null;
  viewCount: number;
  helpfulCount: number;
  notHelpfulCount: number;
  tags: string[];
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KBCategory {
  id: string;
  name: string;
  parentId: string | null;
  children: KBCategory[];
}

export default async function KBPage() {
  const [articles, categories, people] = await Promise.all([
    // Without a status the API returns published articles only.
    load<Article[]>('/kb/articles?status=all'),
    load<KBCategory[]>('/kb/categories'),
    loadPeople(),
  ]);

  return (
    <KBPageClient
      articles={articles.data ?? []}
      categories={categories.data ?? []}
      people={people}
      loadError={articles.error ?? categories.error}
    />
  );
}
