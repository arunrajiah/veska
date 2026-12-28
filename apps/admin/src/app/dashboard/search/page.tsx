import { load } from '../service-desk/_load';
import { SearchPageClient } from './_components.js';

export interface SearchResult {
  id: string;
  entityType: string;
  title: string;
  subtitle: string;
  href: string;
}

interface SearchPageProps {
  searchParams: Promise<{ q?: string; types?: string }>;
}

export default async function SearchPage({ searchParams }: SearchPageProps) {
  const params = await searchParams;
  const q = (params.q ?? '').trim();
  const types = params.types ?? '';

  // The type chips filter in the page, so every type keeps its count.
  const { data, error } = q
    ? await load<{ results: SearchResult[] }>(`/search?q=${encodeURIComponent(q)}&limit=50`)
    : { data: null, error: null };

  return (
    <SearchPageClient
      key={q}
      results={data?.results ?? []}
      query={q}
      initialTypes={types}
      loadError={error}
    />
  );
}
