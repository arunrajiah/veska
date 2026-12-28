'use client';

import { useState, useTransition } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Plus, X } from 'lucide-react';

import { fmtDate, send, type ProductOption, type WarehouseOption } from '../_shared.js';

export interface MovementRecord {
  id: string;
  data: {
    product_id?: string;
    product_name?: string;
    warehouse_id?: string;
    warehouse_name?: string;
    type?: string;
    quantity?: number;
    reference?: string;
    notes?: string;
  };
  createdAt: string;
}

function MovementTypeBadge({ type }: { type?: string | undefined }) {
  const colors: Record<string, string> = {
    in: 'bg-green-50 text-green-700',
    out: 'bg-red-50 text-red-700',
    adjustment: 'bg-blue-50 text-blue-700',
  };
  const t = type ?? 'in';
  return (
    <span
      className={`text-xs px-2 py-0.5 rounded-full font-medium capitalize ${colors[t] ?? 'bg-gray-100 text-gray-600'}`}
    >
      {t}
    </span>
  );
}

function RecordMovementSlideOver({
  products,
  warehouses,
  initialProductId,
  onClose,
  onSaved,
}: {
  products: ProductOption[];
  warehouses: WarehouseOption[];
  initialProductId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [type, setType] = useState<string>('in');

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError('');
    const fd = new FormData(e.currentTarget);
    try {
      await send('POST', '/inventory/movements', {
        product_id: fd.get('product_id') as string,
        warehouse_id: fd.get('warehouse_id') as string,
        type,
        quantity: Number(fd.get('quantity')),
        reference: (fd.get('reference') as string) || undefined,
        notes: (fd.get('notes') as string) || undefined,
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save');
    } finally {
      setSaving(false);
    }
  }

  const inputClass =
    'w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900';

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-black/30" onClick={onClose} />
      <div className="relative bg-white w-full max-w-md h-full overflow-y-auto shadow-xl flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
          <h2 className="text-base font-semibold text-gray-900">Record Movement</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X size={18} />
          </button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 px-6 py-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Product *</label>
            <select
              name="product_id"
              required
              defaultValue={initialProductId}
              className={`${inputClass} bg-white`}
            >
              <option value="">Select a product</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.data.name}
                  {p.data.sku ? ` (${p.data.sku})` : ''}
                </option>
              ))}
            </select>
            {products.length === 0 && (
              <p className="text-xs text-gray-500 mt-1">
                <Link href="/dashboard/inventory/products?new=true" className="underline">
                  Add a product
                </Link>{' '}
                first.
              </p>
            )}
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Movement Type *</label>
            <select
              name="type"
              required
              value={type}
              onChange={(e) => setType(e.target.value)}
              className={inputClass}
            >
              <option value="in">In (stock received)</option>
              <option value="out">Out (stock shipped)</option>
              <option value="adjustment">Adjustment (set the counted quantity)</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              {type === 'adjustment' ? 'Quantity counted *' : 'Quantity *'}
            </label>
            <input
              name="quantity"
              type="number"
              min={type === 'adjustment' ? '0' : '0.01'}
              step="any"
              required
              className={inputClass}
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Warehouse *</label>
            <select
              name="warehouse_id"
              required
              defaultValue={warehouses.length === 1 ? warehouses[0]?.id : ''}
              className={`${inputClass} bg-white`}
            >
              <option value="">Select a warehouse</option>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.data.name}
                </option>
              ))}
            </select>
            {warehouses.length === 0 && (
              <p className="text-xs text-gray-500 mt-1">
                <Link href="/dashboard/inventory/warehouses?new=true" className="underline">
                  Add a warehouse
                </Link>{' '}
                first.
              </p>
            )}
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Reference</label>
            <input
              name="reference"
              className={inputClass}
              placeholder="PO number, shipment ID, etc."
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Notes</label>
            <textarea
              name="notes"
              rows={2}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 resize-none"
            />
          </div>
          {error && <p className="text-xs text-red-500">{error}</p>}
          <div className="flex gap-3 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="bg-gray-900 text-white text-sm px-5 py-2 rounded-lg hover:bg-gray-700 disabled:opacity-50 transition-colors"
            >
              {saving ? 'Saving…' : 'Record Movement'}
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

export function MovementsClient({
  movements: initial,
  products,
  warehouses,
}: {
  movements: MovementRecord[];
  products: ProductOption[];
  warehouses: WarehouseOption[];
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const searchParams = useSearchParams();
  const [showAdd, setShowAdd] = useState(searchParams.get('new') === 'true');

  return (
    <div className="px-8 py-8 max-w-6xl">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Stock Movements</h1>
          <p className="text-sm text-gray-500 mt-0.5">{initial.length} movements</p>
        </div>
        <button
          onClick={() => setShowAdd(true)}
          className="flex items-center gap-1.5 bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 transition-colors"
        >
          <Plus size={15} /> Record Movement
        </button>
      </div>

      {initial.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-8 py-16 text-center">
          <p className="text-gray-400 text-sm">No movements yet.</p>
        </div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50">
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Date</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Product</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Type</th>
                <th className="text-right px-4 py-3 text-xs font-medium text-gray-500">Qty</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Warehouse</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Reference</th>
              </tr>
            </thead>
            <tbody>
              {initial.map((mv) => {
                const d = mv.data;
                return (
                  <tr
                    key={mv.id}
                    className="border-b border-gray-50 last:border-0 hover:bg-gray-50/50"
                  >
                    <td className="px-4 py-3 text-xs text-gray-400">{fmtDate(mv.createdAt)}</td>
                    <td className="px-4 py-3 text-gray-700">
                      {d.product_name || d.product_id || '-'}
                    </td>
                    <td className="px-4 py-3">
                      <MovementTypeBadge type={d.type} />
                    </td>
                    <td className="px-4 py-3 text-right font-semibold text-gray-900">
                      {d.quantity ?? 0}
                    </td>
                    <td className="px-4 py-3 text-gray-500 text-xs">{d.warehouse_name || '-'}</td>
                    <td className="px-4 py-3 text-gray-500 text-xs">{d.reference || '-'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {showAdd && (
        <RecordMovementSlideOver
          products={products}
          warehouses={warehouses}
          initialProductId={searchParams.get('productId') ?? ''}
          onClose={() => setShowAdd(false)}
          onSaved={() => startTransition(() => router.refresh())}
        />
      )}
    </div>
  );
}
