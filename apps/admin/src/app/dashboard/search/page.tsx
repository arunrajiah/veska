import { serverFetch } from '@/lib/api.js';
import { SearchPageClient } from './_components.js';


interface SearchResult {
  id: string;
  type: string;
  data: Record<string, unknown>;
  createdAt?: string;
}

interface SearchResponse {
  results: SearchResult[];
}

interface SearchPageProps {
  searchParams: Promise<{ q?: string; types?: string }>;
}

export default async function SearchPage({ searchParams }: SearchPageProps) {
  const params = await searchParams;
  const q = params.q ?? '';
  const types = params.types ?? '';

  let results: SearchResult[] = [];

  if (q.trim()) {
    try {
      const query = new URLSearchParams({ q: q.trim(), ...(types ? { types } : {}) });

      const res = await serverFetch(`/search?${query}`);
      if (res.ok) {
        const json = (await res.json()) as SearchResponse | SearchResult[];
        results = Array.isArray(json) ? json : (json.results ?? []);
      }
    } catch {
      // fall through to empty results
    }
  }

  return <SearchPageClient results={results} query={q} initialTypes={types} />;
}
