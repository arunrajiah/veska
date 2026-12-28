'use client';

import { useState, useTransition } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Plus, X, Trash2 } from 'lucide-react';
import Link from 'next/link';

import {
  SO_STATUSES,
  SO_STATUS_COLORS,
  fmtDate,
  money,
  send,
  today,
  type ProductOption,
} from '../../inventory/_shared.js';
import { orderedThisMonth, type OrderRecord } from './_orders.js';

function OrderStatusBadge({ status }: { status?: string | undefined }) {
  const s = status ?? 'draft';
  return (
    <span
      className={`text-xs px-2 py-0.5 rounded-full font-medium capitalize ${SO_STATUS_COLORS[s] ?? 'bg-gray-100 text-gray-600'}`}
    >
      {s}
    </span>
  );
}

interface OrderItem {
  product_id: string;
  description: string;
  quantity: number;
  unit_price: number;
}

const emptyItem = (): OrderItem => ({
  product_id: '',
  description: '',
  quantity: 1,
  unit_price: 0,
});

function NewOrderSlideOver({
  products,
  currency,
  onClose,
  onSaved,
}: {
  products: ProductOption[];
  currency: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [items, setItems] = useState<OrderItem[]>([emptyItem()]);

  function addItem() {
    setItems((prev) => [...prev, emptyItem()]);
  }

  function removeItem(idx: number) {
    setItems((prev) => prev.filter((_, i) => i !== idx));
  }

  function updateItem(idx: number, field: keyof OrderItem, value: string | number) {
    setItems((prev) => prev.map((item, i) => (i === idx ? { ...item, [field]: value } : item)));
  }

  function pickProduct(idx: number, productId: string) {
    const product = products.find((p) => p.id === productId);
    setItems((prev) =>
      prev.map((item, i) =>
        i !== idx
          ? item
          : product
            ? {
                ...item,
                product_id: product.id,
                description: product.data.name ?? '',
                unit_price: Number(product.data.unit_price ?? 0),
              }
            : { ...item, product_id: '' },
      ),
    );
  }

  const total = items.reduce((sum, item) => sum + item.quantity * item.unit_price, 0);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError('');
    const fd = new FormData(e.currentTarget);
    try {
      await send('POST', '/sales/orders', {
        customer_name: fd.get('customer_name') as string,
        shipping_address: (fd.get('shipping_address') as string) || undefined,
        order_date: today(),
        delivery_date: (fd.get('delivery_date') as string) || undefined,
        items: items.map(({ product_id, ...item }) => ({
          ...item,
          ...(product_id ? { product_id } : {}),
        })),
        total,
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
      <div className="relative bg-white w-full max-w-xl h-full overflow-y-auto shadow-xl flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
          <h2 className="text-base font-semibold text-gray-900">New Order</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X size={18} />
          </button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 px-6 py-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Customer Name *</label>
            <input name="customer_name" required className={inputClass} />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Shipping Address</label>
            <textarea
              name="shipping_address"
              rows={2}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 resize-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Delivery Date</label>
            <input name="delivery_date" type="date" className={inputClass} />
          </div>

          {/* Items */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-medium text-gray-700">Order Items</label>
              <button
                type="button"
                onClick={addItem}
                className="text-xs text-indigo-600 hover:text-indigo-800 flex items-center gap-1"
              >
                <Plus size={12} /> Add Item
              </button>
            </div>
            <div className="space-y-2">
              {items.map((item, idx) => (
                <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                  <div className="col-span-5 space-y-1">
                    <select
                      aria-label="Product"
                      value={item.product_id}
                      onChange={(e) => pickProduct(idx, e.target.value)}
                      className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-xs outline-none focus:ring-2 focus:ring-gray-900 bg-white"
                    >
                      <option value="">Not a listed product</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.data.name}
                          {p.data.sku ? ` (${p.data.sku})` : ''}
                        </option>
                      ))}
                    </select>
                    <input
                      required
                      placeholder="Description"
                      value={item.description}
                      onChange={(e) => updateItem(idx, 'description', e.target.value)}
                      className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-xs outline-none focus:ring-2 focus:ring-gray-900"
                    />
                  </div>
                  <div className="col-span-2">
                    <input
                      type="number"
                      min="0.01"
                      step="any"
                      required
                      placeholder="Qty"
                      value={item.quantity}
                      onChange={(e) => updateItem(idx, 'quantity', parseFloat(e.target.value) || 0)}
                      className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-xs outline-none focus:ring-2 focus:ring-gray-900"
                    />
                  </div>
                  <div className="col-span-2">
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="Unit price"
                      value={item.unit_price}
                      onChange={(e) =>
                        updateItem(idx, 'unit_price', parseFloat(e.target.value) || 0)
                      }
                      className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-xs outline-none focus:ring-2 focus:ring-gray-900"
                    />
                  </div>
                  <div className="col-span-2 text-xs text-gray-500 text-right">
                    {money(item.quantity * item.unit_price, currency)}
                  </div>
                  <div className="col-span-1">
                    <button
                      type="button"
                      onClick={() => removeItem(idx)}
                      disabled={items.length === 1}
                      className="text-gray-300 hover:text-red-500 disabled:opacity-20"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-3 text-right space-y-0.5">
              <p className="text-sm font-semibold text-gray-900">Total: {money(total, currency)}</p>
            </div>
          </div>

          {error && <p className="text-xs text-red-500">{error}</p>}
          <div className="flex gap-3 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="bg-gray-900 text-white text-sm px-5 py-2 rounded-lg hover:bg-gray-700 disabled:opacity-50 transition-colors"
            >
              {saving ? 'Creating…' : 'Create Order'}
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

type FilterTab = 'all' | (typeof SO_STATUSES)[number];

export function OrdersClient({
  orders: initial,
  products,
  currency,
}: {
  orders: OrderRecord[];
  products: ProductOption[];
  currency: string;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [filter, setFilter] = useState<FilterTab>('all');
  const searchParams = useSearchParams();
  const [showAdd, setShowAdd] = useState(searchParams.get('new') === 'true');

  const totalOrders = initial.length;
  const toFulfil = initial.filter((o) =>
    ['confirmed', 'picking'].includes(o.data.status ?? 'draft'),
  ).length;
  const shipped = initial.filter((o) => o.data.status === 'shipped').length;

  const filtered = initial.filter((o) => {
    if (filter === 'all') return true;
    return (o.data.status ?? 'draft') === filter;
  });

  const TABS: { key: FilterTab; label: string }[] = [
    { key: 'all', label: 'All' },
    ...SO_STATUSES.map((s) => ({ key: s, label: s.charAt(0).toUpperCase() + s.slice(1) })),
  ];

  return (
    <div className="px-8 py-8 max-w-7xl">
      {/* Stats */}
      <div className="grid grid-cols-4 gap-4 mb-6">
        {[
          { label: 'Total Orders', value: totalOrders },
          { label: 'To Fulfil', value: toFulfil },
          { label: 'Shipped', value: shipped },
          { label: 'Ordered This Month', value: money(orderedThisMonth(initial), currency) },
        ].map((s) => (
          <div key={s.label} className="bg-white border border-gray-200 rounded-xl shadow-sm p-4">
            <p className="text-xs text-gray-500 mb-1">{s.label}</p>
            <p className="text-2xl font-bold text-gray-900">{s.value}</p>
          </div>
        ))}
      </div>

      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-xl font-semibold text-gray-900">Sales Orders</h1>
        <button
          onClick={() => setShowAdd(true)}
          className="flex items-center gap-1.5 bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 transition-colors"
        >
          <Plus size={15} /> New Order
        </button>
      </div>

      {/* Filter Tabs */}
      <div className="flex gap-1 border-b border-gray-200 mb-4">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setFilter(t.key)}
            className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${
              filter === t.key
                ? 'border-gray-900 text-gray-900'
                : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Table */}
      {filtered.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-8 py-16 text-center">
          <p className="text-gray-400 text-sm">No orders found.</p>
        </div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50">
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Order #</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Customer</th>
                <th className="text-right px-4 py-3 text-xs font-medium text-gray-500">Items</th>
                <th className="text-right px-4 py-3 text-xs font-medium text-gray-500">Total</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Status</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                  Order Date
                </th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                  Delivery Date
                </th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody>
              {filtered.map((order) => {
                const d = order.data;
                const orderNum = d.number ?? order.id.slice(0, 8).toUpperCase();
                const itemCount = d.items?.length ?? 0;
                return (
                  <tr
                    key={order.id}
                    className="border-b border-gray-50 last:border-0 hover:bg-gray-50/50"
                  >
                    <td className="px-4 py-3">
                      <Link
                        href={`/dashboard/sales/orders/${order.id}`}
                        className="font-mono text-xs text-gray-600 hover:text-gray-900 hover:underline"
                      >
                        {orderNum}
                      </Link>
                    </td>
                    <td className="px-4 py-3 text-gray-700">{d.customer_name || '-'}</td>
                    <td className="px-4 py-3 text-right text-gray-500">{itemCount}</td>
                    <td className="px-4 py-3 text-right font-medium text-gray-900">
                      {money(d.total, currency)}
                    </td>
                    <td className="px-4 py-3">
                      <OrderStatusBadge status={d.status} />
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-400">{fmtDate(d.order_date)}</td>
                    <td className="px-4 py-3 text-xs text-gray-400">{fmtDate(d.delivery_date)}</td>
                    <td className="px-4 py-3 text-right">
                      <Link
                        href={`/dashboard/sales/orders/${order.id}`}
                        className="text-xs text-gray-500 hover:text-gray-900"
                      >
                        View →
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {showAdd && (
        <NewOrderSlideOver
          products={products}
          currency={currency}
          onClose={() => setShowAdd(false)}
          onSaved={() => startTransition(() => router.refresh())}
        />
      )}
    </div>
  );
}
