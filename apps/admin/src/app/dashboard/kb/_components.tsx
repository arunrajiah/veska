'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import {
  Plus,
  X,
  Eye,
  ThumbsUp,
  ThumbsDown,
  BookOpen,
  Tag,
  Search,
  ChevronRight,
  ChevronDown,
  FileText,
} from 'lucide-react';
import Link from 'next/link';
import { LocalTime } from '@/components/local-time';
import { currentIdentityId } from '@/lib/api-client';
import { callApi, messageOf, nameFor, type Person } from '../service-desk/_api';
import type { Article, KBCategory } from './page';

const STATUS_COLORS: Record<string, string> = {
  draft: 'bg-gray-100 text-gray-600',
  published: 'bg-green-100 text-green-700',
  archived: 'bg-amber-100 text-amber-700',
};

/** The category tree as a flat list, for select boxes. */
export function flatCategories(cats: KBCategory[]): KBCategory[] {
  return cats.flatMap((c) => [c, ...flatCategories(c.children)]);
}

function truncate(str: string, max: number): string {
  return str.length <= max ? str : str.slice(0, max) + '…';
}

// ─── New Article Modal ────────────────────────────────────────────────────────
function NewArticleModal({
  open,
  onClose,
  categories,
}: {
  open: boolean;
  onClose: () => void;
  categories: KBCategory[];
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const router = useRouter();
  const [, startTransition] = useTransition();

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError('');
    const fd = new FormData(e.currentTarget);
    const tagsRaw = (fd.get('tags') as string) ?? '';
    const body = {
      title: fd.get('title') as string,
      categoryId: (fd.get('categoryId') as string) || undefined,
      content: (fd.get('content') as string) || undefined,
      tags: tagsRaw
        ? tagsRaw
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean)
        : [],
      status: fd.get('status') as string,
      authorId: currentIdentityId() ?? undefined,
    };
    try {
      await callApi('/kb/articles', 'POST', body);
      onClose();
      startTransition(() => router.refresh());
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="fixed inset-0 bg-black/40" onClick={onClose} />
      <div className="relative bg-white w-full max-w-lg rounded-2xl shadow-xl flex flex-col max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
          <h2 className="text-base font-semibold text-gray-900">New Article</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X size={18} />
          </button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="px-6 py-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Title *</label>
            <input
              name="title"
              required
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Category</label>
              <select
                name="categoryId"
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              >
                <option value="">None</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Status</label>
              <select
                name="status"
                defaultValue="draft"
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              >
                <option value="draft">Draft</option>
                <option value="published">Published</option>
              </select>
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Content</label>
            <textarea
              name="content"
              rows={8}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 resize-none font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              Tags (comma-separated)
            </label>
            <input
              name="tags"
              placeholder="e.g. onboarding, billing"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
            />
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
          <div className="flex gap-3 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="bg-gray-900 text-white text-sm px-5 py-2 rounded-lg hover:bg-gray-700 disabled:opacity-50 transition-colors"
            >
              {saving ? 'Creating…' : 'Create Article'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="border border-gray-200 text-gray-600 text-sm px-5 py-2 rounded-lg hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ─── Category Tree Node ───────────────────────────────────────────────────────
function CategoryNode({
  cat,
  counts,
  selected,
  onSelect,
  depth = 0,
}: {
  cat: KBCategory;
  counts: Map<string, number>;
  selected: string | null;
  onSelect: (id: string | null) => void;
  depth?: number;
}) {
  const [open, setOpen] = useState(true);
  const hasChildren = cat.children.length > 0;
  const count = counts.get(cat.id) ?? 0;
  const isSelected = selected === cat.id;

  return (
    <div>
      <button
        onClick={() => onSelect(isSelected ? null : cat.id)}
        className={`w-full flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg transition-colors text-left ${
          isSelected ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-100'
        }`}
        style={{ paddingLeft: `${12 + depth * 12}px` }}
      >
        {hasChildren ? (
          <span
            onClick={(e) => {
              e.stopPropagation();
              setOpen((v) => !v);
            }}
            className="flex-shrink-0 p-0.5"
          >
            {open ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
          </span>
        ) : (
          <span className="w-4" />
        )}
        <span className="truncate flex-1">{cat.name}</span>
        <span
          className={`text-[10px] px-1.5 py-0.5 rounded-full flex-shrink-0 ${isSelected ? 'bg-[#fff]/20 text-white' : 'bg-gray-200 text-gray-500'}`}
        >
          {count}
        </span>
      </button>
      {hasChildren && open && (
        <div>
          {cat.children.map((child) => (
            <CategoryNode
              key={child.id}
              cat={child}
              counts={counts}
              selected={selected}
              onSelect={onSelect}
              depth={depth + 1}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Article Detail Panel ─────────────────────────────────────────────────────
function ArticleDetail({
  article,
  people,
  onClose,
}: {
  article: Article;
  people: Person[];
  onClose: () => void;
}) {
  const d = article;
  const total = d.helpfulCount + d.notHelpfulCount;
  const helpfulPct = total > 0 ? Math.round((d.helpfulCount / total) * 100) : null;

  return (
    <div className="w-[400px] border-l border-gray-200 bg-white flex flex-col h-full flex-shrink-0">
      <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 flex-shrink-0">
        <h2 className="font-semibold text-gray-900 text-sm line-clamp-1 flex-1 pr-3">
          {d.title}
        </h2>
        <Link href={`/dashboard/kb/${article.id}`} className="text-xs text-indigo-600 hover:underline mr-3">
          Open and edit
        </Link>
        <button onClick={onClose} className="text-gray-400 hover:text-gray-600 flex-shrink-0">
          <X size={16} />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        {/* Meta */}
        <div className="flex flex-wrap items-center gap-2 text-xs text-gray-400">
          <span
            className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${STATUS_COLORS[d.status] ?? 'bg-gray-100 text-gray-600'}`}
          >
            {d.status}
          </span>
          {d.categoryName && (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-indigo-50 text-indigo-700">
              {d.categoryName}
            </span>
          )}
          {d.authorId && <span>by {nameFor(people, d.authorId)}</span>}
          {d.publishedAt && <LocalTime value={d.publishedAt} dateOnly />}
        </div>

        {/* Stats */}
        <div className="flex items-center gap-4 text-xs text-gray-400">
          <span className="flex items-center gap-1">
            <Eye size={11} /> {d.viewCount} views
          </span>
          <span className="flex items-center gap-1">
            <ThumbsUp size={11} className="text-green-500" /> {d.helpfulCount}
          </span>
          <span className="flex items-center gap-1">
            <ThumbsDown size={11} className="text-red-400" /> {d.notHelpfulCount}
          </span>
        </div>

        {/* Helpful ratio bar */}
        {helpfulPct !== null && (
          <div>
            <div className="flex items-center justify-between text-xs text-gray-400 mb-1">
              <span>Helpful</span>
              <span>{helpfulPct}%</span>
            </div>
            <div className="w-full bg-gray-100 rounded-full h-1.5">
              <div
                className="bg-green-500 h-1.5 rounded-full"
                style={{ width: `${helpfulPct}%` }}
              />
            </div>
          </div>
        )}

        {/* Content */}
        {d.content ? (
          <div>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
              Content
            </p>
            <div className="bg-gray-50 border border-gray-200 rounded-xl p-4">
              <p className="text-sm text-gray-700 leading-relaxed whitespace-pre-wrap break-words">
                {d.content}
              </p>
            </div>
          </div>
        ) : (
          <div className="bg-gray-50 border border-gray-200 rounded-xl p-4 text-center">
            <p className="text-xs text-gray-400">No content available.</p>
          </div>
        )}

        {/* Tags */}
        {d.tags.length > 0 && (
          <div className="flex items-center gap-1.5 flex-wrap">
            {d.tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-0.5 text-xs text-gray-500 bg-gray-100 px-2 py-0.5 rounded-full"
              >
                <Tag size={9} /> {tag}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Main Client ──────────────────────────────────────────────────────────────
export function KBPageClient({
  articles,
  categories,
  people,
  loadError,
}: {
  articles: Article[];
  categories: KBCategory[];
  people: Person[];
  loadError: string | null;
}) {
  const router = useRouter();
  const [newCategory, setNewCategory] = useState('');
  const [categoryError, setCategoryError] = useState('');
  const [savingCategory, setSavingCategory] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [selectedArticle, setSelectedArticle] = useState<Article | null>(null);
  const [search, setSearch] = useState('');

  const allCategories = flatCategories(categories);
  const publishedArticles = articles.filter((a) => a.status === 'published').length;
  const counts = new Map<string, number>();
  for (const a of articles) if (a.categoryId) counts.set(a.categoryId, (counts.get(a.categoryId) ?? 0) + 1);

  // A category also shows the articles of the categories below it
  const selectedNode = allCategories.find((c) => c.id === selectedCategory);
  const selectedIds = selectedNode && new Set(flatCategories([selectedNode]).map((c) => c.id));

  const filtered = articles.filter((a) => {
    if (selectedIds && !(a.categoryId && selectedIds.has(a.categoryId))) return false;
    if (search) {
      const q = search.toLowerCase();
      if (!a.title.toLowerCase().includes(q) && !a.content.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  async function addCategory(e: React.FormEvent) {
    e.preventDefault();
    setSavingCategory(true);
    setCategoryError('');
    try {
      await callApi('/kb/categories', 'POST', { name: newCategory.trim() });
      setNewCategory('');
      router.refresh();
    } catch (err) {
      setCategoryError(messageOf(err));
    } finally {
      setSavingCategory(false);
    }
  }

  return (
    <div className="flex flex-col h-full" style={{ height: 'calc(100vh - 56px)' }}>
      {/* Top bar */}
      <div className="px-8 py-5 border-b border-gray-200 bg-white flex-shrink-0">
        <div className="flex items-center justify-between mb-4">
          <div>
            <h1 className="text-2xl font-semibold text-gray-900">Knowledge Base</h1>
            <p className="text-sm text-gray-500 mt-0.5">{articles.length} articles</p>
          </div>
          <button
            onClick={() => setShowNew(true)}
            className="flex items-center gap-1.5 bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 transition-colors"
          >
            <Plus size={15} />
            New Article
          </button>
        </div>

        {loadError && (
          <p role="alert" className="mb-4 text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">
            Could not load articles: {loadError}
          </p>
        )}

        {/* Stats row */}
        <div className="grid grid-cols-3 gap-4">
          {[
            { label: 'Total Articles', value: articles.length, color: 'text-gray-900' },
            { label: 'Published', value: publishedArticles, color: 'text-green-600' },
            { label: 'Categories', value: allCategories.length, color: 'text-blue-600' },
          ].map((s) => (
            <div key={s.label} className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-3">
              <p className={`text-xl font-bold ${s.color}`}>{s.value}</p>
              <p className="text-xs text-gray-500 mt-0.5">{s.label}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Body */}
      <div className="flex flex-1 overflow-hidden">
        {/* Left sidebar: category tree */}
        <div className="w-[220px] border-r border-gray-200 bg-white flex flex-col flex-shrink-0 overflow-y-auto py-3 px-2">
          <button
            onClick={() => setSelectedCategory(null)}
            className={`w-full flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg transition-colors text-left mb-1 ${
              selectedCategory === null
                ? 'bg-gray-900 text-white'
                : 'text-gray-600 hover:bg-gray-100'
            }`}
          >
            <BookOpen size={11} />
            All Articles
            <span
              className={`ml-auto text-[10px] px-1.5 py-0.5 rounded-full ${selectedCategory === null ? 'bg-[#fff]/20 text-white' : 'bg-gray-200 text-gray-500'}`}
            >
              {articles.length}
            </span>
          </button>
          {categories.length > 0 && (
            <div className="space-y-0.5">
              {categories.map((cat) => (
                <CategoryNode
                  key={cat.id}
                  cat={cat}
                  counts={counts}
                  selected={selectedCategory}
                  onSelect={setSelectedCategory}
                />
              ))}
            </div>
          )}
          <form onSubmit={(e) => void addCategory(e)} className="mt-3 px-1 space-y-1">
            <div className="flex gap-1">
              <input
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                aria-label="New category name"
                placeholder="New category"
                className="min-w-0 flex-1 border border-gray-200 rounded-lg px-2 py-1 text-xs outline-none focus:ring-2 focus:ring-gray-900"
              />
              <button
                type="submit"
                disabled={savingCategory || !newCategory.trim()}
                className="border border-gray-200 text-gray-600 text-xs px-2 rounded-lg hover:bg-gray-50 disabled:opacity-50"
              >
                Add
              </button>
            </div>
            {categoryError && <p className="text-xs text-red-500">{categoryError}</p>}
          </form>
        </div>

        {/* Article list */}
        <div className="flex-1 overflow-y-auto bg-gray-50">
          {/* Search */}
          <div className="px-5 py-3 border-b border-gray-200 bg-white flex items-center gap-2 sticky top-0 z-10">
            <Search size={14} className="text-gray-400 flex-shrink-0" />
            <input
              type="search"
              placeholder="Search articles…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="flex-1 text-sm outline-none bg-transparent placeholder-gray-400"
            />
          </div>

          {filtered.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-center px-8">
              <FileText size={32} className="text-gray-200 mb-3" />
              <p className="text-gray-400 text-sm">No articles found.</p>
            </div>
          ) : (
            <div className="p-4 space-y-2">
              {filtered.map((article) => {
                const d = article;
                const excerpt = d.content ? truncate(d.content, 120) : null;
                const total = d.helpfulCount + d.notHelpfulCount;
                const helpfulPct = total > 0 ? Math.round((d.helpfulCount / total) * 100) : null;
                const isSelected = selectedArticle?.id === article.id;

                return (
                  <div
                    key={article.id}
                    onClick={() => setSelectedArticle(isSelected ? null : article)}
                    className={`bg-white border rounded-xl p-4 cursor-pointer transition-all ${
                      isSelected
                        ? 'border-gray-900 shadow-sm'
                        : 'border-gray-200 hover:shadow-sm hover:border-gray-300'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <h3 className="font-medium text-gray-900 line-clamp-1 flex-1 text-sm">
                        {d.title}
                      </h3>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium flex-shrink-0 ${STATUS_COLORS[d.status] ?? 'bg-gray-100 text-gray-600'}`}
                      >
                        {d.status}
                      </span>
                    </div>
                    {d.categoryName && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-indigo-50 text-indigo-700 mb-2">
                        {d.categoryName}
                      </span>
                    )}
                    {excerpt && (
                      <p className="text-xs text-gray-500 leading-relaxed mb-2">{excerpt}</p>
                    )}
                    <div className="flex items-center gap-3 text-xs text-gray-400 flex-wrap">
                      {d.authorId && <span>{nameFor(people, d.authorId)}</span>}
                      <span className="flex items-center gap-0.5">
                        <Eye size={11} /> {d.viewCount}
                      </span>
                      <span className="flex items-center gap-0.5">
                        <ThumbsUp size={11} className="text-green-500" /> {d.helpfulCount}
                      </span>
                      <span className="flex items-center gap-0.5">
                        <ThumbsDown size={11} className="text-red-400" /> {d.notHelpfulCount}
                      </span>
                    </div>
                    {helpfulPct !== null && (
                      <div className="mt-2">
                        <div className="w-full bg-gray-100 rounded-full h-1">
                          <div
                            className="bg-green-400 h-1 rounded-full"
                            style={{ width: `${helpfulPct}%` }}
                          />
                        </div>
                      </div>
                    )}
                    {d.tags.length > 0 && (
                      <div className="flex items-center gap-1 mt-2 flex-wrap">
                        {d.tags.slice(0, 3).map((tag) => (
                          <span
                            key={tag}
                            className="inline-flex items-center gap-0.5 text-xs text-gray-400"
                          >
                            <Tag size={9} />
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Article detail panel */}
        {selectedArticle && (
          <ArticleDetail article={selectedArticle} people={people} onClose={() => setSelectedArticle(null)} />
        )}
      </div>

      <NewArticleModal
        open={showNew}
        onClose={() => setShowNew(false)}
        categories={allCategories}
      />
    </div>
  );
}
