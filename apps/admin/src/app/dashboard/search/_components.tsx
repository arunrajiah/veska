'use client';

import { useState, useTransition } from 'react';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Search,
  FileText,
  Building2,
  Users,
  Receipt,
  Package,
  Folder,
  ShoppingCart,
} from 'lucide-react';

import type { SearchResult } from './page.js';

interface SearchPageClientProps {
  results: SearchResult[];
  query: string;
  initialTypes: string;
  loadError: string | null;
}

const ENTITY_ICONS: Record<string, React.ElementType> = {
  Invoice: Receipt,
  Employee: Users,
  Expense: FileText,
  PurchaseOrder: ShoppingCart,
  InventoryItem: Package,
  Project: Folder,
  Company: Building2,
  Contact: Users,
  Deal: Folder,
  Lead: Users,
};

const ENTITY_COLORS: Record<string, string> = {
  Invoice: 'bg-blue-50 text-blue-700',
  Employee: 'bg-purple-50 text-purple-700',
  Expense: 'bg-orange-50 text-orange-700',
  PurchaseOrder: 'bg-cyan-50 text-cyan-700',
  InventoryItem: 'bg-yellow-50 text-yellow-700',
  Project: 'bg-pink-50 text-pink-700',
  Company: 'bg-indigo-50 text-indigo-700',
  Contact: 'bg-teal-50 text-teal-700',
  Deal: 'bg-rose-50 text-rose-700',
  Lead: 'bg-violet-50 text-violet-700',
};

/** 'PurchaseOrder' to 'Purchase order' */
function typeLabel(type: string): string {
  const words = type.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function ResultSkeleton() {
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-4 animate-pulse">
      <div className="flex items-start gap-3">
        <div className="w-16 h-5 bg-gray-200 rounded-full" />
        <div className="flex-1 space-y-2">
          <div className="h-4 bg-gray-200 rounded w-1/3" />
          <div className="h-3 bg-gray-100 rounded w-2/3" />
          <div className="h-3 bg-gray-100 rounded w-1/2" />
        </div>
      </div>
    </div>
  );
}

export function SearchPageClient({ results, query, initialTypes, loadError }: SearchPageClientProps) {
  const router = useRouter();
  const [input, setInput] = useState(query);
  const [isPending, startTransition] = useTransition();
  const [activeTypes, setActiveTypes] = useState<string[]>(
    initialTypes ? initialTypes.split(',').filter(Boolean) : [],
  );

  const allTypes = Array.from(new Set(results.map((r) => r.entityType)));

  const filtered =
    activeTypes.length === 0 ? results : results.filter((r) => activeTypes.includes(r.entityType));

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const params = new URLSearchParams();
    if (input.trim()) params.set('q', input.trim());
    if (activeTypes.length > 0) params.set('types', activeTypes.join(','));
    startTransition(() => {
      router.push(`/dashboard/search?${params.toString()}`);
    });
  }

  function toggleType(type: string) {
    setActiveTypes((prev) => (prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type]));
  }

  return (
    <div className="px-8 py-8 max-w-4xl">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-gray-900">Global Search</h1>
        <p className="text-sm text-gray-500 mt-1">Search records across your workspace.</p>
      </div>

      {/* Search input */}
      <form onSubmit={handleSubmit} className="flex gap-2 mb-6">
        <div className="relative flex-1">
          <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Search invoices, customers, employees…"
            className="w-full pl-9 pr-4 py-2.5 border border-gray-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
          />
        </div>
        <button
          type="submit"
          disabled={isPending}
          className="px-5 py-2.5 rounded-lg bg-gray-900 text-white text-sm font-medium hover:bg-gray-700 transition-colors disabled:opacity-50"
        >
          {isPending ? 'Searching…' : 'Search'}
        </button>
      </form>

      {/* Type filter chips */}
      {allTypes.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-6">
          <button
            onClick={() => setActiveTypes([])}
            className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
              activeTypes.length === 0
                ? 'bg-gray-900 text-white border-gray-900'
                : 'bg-white text-gray-600 border-gray-200 hover:border-gray-400'
            }`}
          >
            All ({results.length})
          </button>
          {allTypes.map((type) => {
            const count = results.filter((r) => r.entityType === type).length;
            const active = activeTypes.includes(type);
            return (
              <button
                key={type}
                onClick={() => toggleType(type)}
                className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                  active
                    ? 'bg-gray-900 text-white border-gray-900'
                    : 'bg-white text-gray-600 border-gray-200 hover:border-gray-400'
                }`}
              >
                {typeLabel(type)} ({count})
              </button>
            );
          })}
        </div>
      )}

      {/* Results */}
      {isPending ? (
        <div className="space-y-3">
          <ResultSkeleton />
          <ResultSkeleton />
          <ResultSkeleton />
        </div>
      ) : loadError ? (
        <p role="alert" className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">
          Search failed: {loadError}
        </p>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center py-20 text-center">
          <Search size={40} className="text-gray-300 mb-4" />
          <p className="text-sm font-medium text-gray-500">
            {query.length === 1
              ? 'Type at least 2 letters to search'
              : query
                ? `No results found for "${query}"`
                : 'Enter a search term to get started'}
          </p>
          <p className="text-xs text-gray-400 mt-1">
            Try different keywords or remove type filters.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((result) => {
            const Icon = ENTITY_ICONS[result.entityType] ?? FileText;
            const colorClass = ENTITY_COLORS[result.entityType] ?? 'bg-gray-50 text-gray-700';
            const card = (
                <div className="flex items-start gap-3">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium flex-shrink-0 ${colorClass}`}
                  >
                    <Icon size={11} />
                    {typeLabel(result.entityType)}
                  </span>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-gray-900 truncate">{result.title}</p>
                    <p className="text-xs text-gray-500 mt-0.5 truncate">{result.subtitle}</p>
                  </div>
                </div>
            );
            const key = `${result.entityType}-${result.id}`;
            const box = 'block bg-white border border-gray-200 rounded-xl p-4';
            // Types without a page of their own come back pointing at the dashboard
            return result.href === '/dashboard' ? (
              <div key={key} className={box}>
                {card}
              </div>
            ) : (
              <Link
                key={key}
                href={result.href as Route}
                className={`${box} hover:border-gray-300 hover:shadow-sm transition-all`}
              >
                {card}
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function GlobalSearchBar() {
  const router = useRouter();
  const [value, setValue] = useState('');
  const [isPending, startTransition] = useTransition();

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!value.trim()) return;
    startTransition(() => {
      router.push(`/dashboard/search?q=${encodeURIComponent(value.trim())}`);
    });
  }

  return (
    <form onSubmit={handleSubmit} className="relative">
      <Search
        size={14}
        className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none"
      />
      <input
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Search…"
        disabled={isPending}
        className="w-48 pl-8 pr-3 py-1.5 border border-gray-200 rounded-lg text-xs focus:outline-none focus:ring-2 focus:ring-gray-900 focus:w-64 transition-all disabled:opacity-50 bg-gray-50 focus:bg-white"
      />
    </form>
  );
}
