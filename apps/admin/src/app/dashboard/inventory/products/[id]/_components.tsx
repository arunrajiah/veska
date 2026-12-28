'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

import { send } from '../../_shared.js';
import type { ProductRecord } from '../_components.js';

type ProductData = ProductRecord['data'];

export function EditProductToggle({ productId, data }: { productId: string; data: ProductData }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError('');
    const fd = new FormData(e.currentTarget);
    // An emptied field is cleared.
    const text = (name: string) => (fd.get(name) as string).trim() || null;
    const num = (name: string) => (fd.get(name) ? Number(fd.get(name)) : null);
    try {
      await send('PATCH', `/inventory/products/${productId}`, {
        name: fd.get('name') as string,
        ...(text('sku') ? { sku: text('sku') } : {}),
        category: text('category'),
        description: text('description'),
        unit_price: num('unit_price'),
        cost_price: num('cost_price'),
        reorder_level: num('reorder_level'),
        status: fd.get('status') as string,
      });
      router.refresh();
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save');
    } finally {
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <button
        onClick={() => setEditing(true)}
        className="text-sm px-4 py-2 rounded-lg border border-gray-200 text-gray-700 hover:bg-gray-50 transition-colors"
      >
        Edit
      </button>
    );
  }

  const inputClass =
    'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900';

  return (
    <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-6">
      <h2 className="text-sm font-semibold text-gray-700 mb-4">Edit Product</h2>
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Name *</label>
          <input name="name" defaultValue={data.name ?? ''} required className={inputClass} />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">SKU</label>
          <input name="sku" defaultValue={data.sku ?? ''} className={inputClass} />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Category</label>
          <input name="category" defaultValue={data.category ?? ''} className={inputClass} />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Description</label>
          <textarea
            name="description"
            rows={2}
            defaultValue={data.description ?? ''}
            className={inputClass}
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Price</label>
            <input
              name="unit_price"
              type="number"
              min="0"
              step="0.01"
              defaultValue={data.unit_price ?? ''}
              className={inputClass}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Cost</label>
            <input
              name="cost_price"
              type="number"
              min="0"
              step="0.01"
              defaultValue={data.cost_price ?? ''}
              className={inputClass}
            />
          </div>
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Reorder Level</label>
          <input
            name="reorder_level"
            type="number"
            min="0"
            defaultValue={data.reorder_level ?? ''}
            className={inputClass}
          />
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-700 mb-1">Status</label>
          <select name="status" defaultValue={data.status ?? 'active'} className={inputClass}>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
        </div>
        {error && <p className="text-xs text-red-500">{error}</p>}
        <div className="flex gap-3">
          <button
            type="submit"
            disabled={saving}
            className="bg-gray-900 text-white text-sm px-5 py-2 rounded-lg hover:bg-gray-700 disabled:opacity-50 transition-colors"
          >
            {saving ? 'Saving…' : 'Save Changes'}
          </button>
          <button
            type="button"
            onClick={() => setEditing(false)}
            className="border border-gray-200 text-gray-600 text-sm px-5 py-2 rounded-lg hover:bg-gray-50 transition-colors"
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
