'use client';

import { useState, useTransition } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Plus, X, ChevronDown, ChevronRight } from 'lucide-react';

import {
  fmtDate,
  send,
  today,
  type ProductOption,
  type WarehouseOption,
} from '../../inventory/_shared.js';
import type { PurchaseOrder } from '../orders/_components.js';

export interface GRN {
  id: string;
  createdAt: string;
  data: {
    number?: string;
    po_id?: string;
    po_number?: string;
    vendor_name?: string | null;
    status?: string;
    received_date?: string;
    warehouse_name?: string;
    items?: Array<{
      product_id?: string;
      product_name: string;
      ordered_qty: number;
      received_qty: number;
    }>;
    notes?: string;
  };
}

interface GRNItem {
  product_id: string;
  product_name: string;
  ordered_qty: number;
  already: number;
  received_qty: number;
  unit_cost: number;
}

const poNumber = (o: PurchaseOrder) => o.data.number ?? o.id.slice(0, 8).toUpperCase();

function RecordGRNSlideOver({
  grns,
  orders,
  products,
  warehouses,
  initialOrderId,
  onClose,
  onSaved,
}: {
  grns: GRN[];
  orders: PurchaseOrder[];
  products: ProductOption[];
  warehouses: WarehouseOption[];
  initialOrderId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  // Orders that are approved and still have goods to come
  const open = orders.filter(
    (o) =>
      ['approved', 'ordered', 'partial_received'].includes(o.data.status ?? 'draft') &&
      (o.data.items?.length ?? 0) > 0,
  );

  /** The order's lines, each with what is still to arrive after earlier receipts. */
  function linesOf(orderId: string): GRNItem[] {
    const received = new Map<string, number>();
    for (const g of grns.filter((g) => g.data.po_id === orderId)) {
      for (const i of g.data.items ?? []) {
        received.set(i.product_name, (received.get(i.product_name) ?? 0) + Number(i.received_qty));
      }
    }
    return (open.find((o) => o.id === orderId)?.data.items ?? []).map((i) => {
      const already = Math.min(received.get(i.description) ?? 0, i.quantity);
      received.set(i.description, (received.get(i.description) ?? 0) - already);
      return {
        product_id: products.some((p) => p.id === i.product_id) ? (i.product_id ?? '') : '',
        product_name: i.description,
        ordered_qty: i.quantity,
        already,
        received_qty: i.quantity - already,
        unit_cost: i.unit_price,
      };
    });
  }

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [orderId, setOrderId] = useState(
    open.some((o) => o.id === initialOrderId) ? initialOrderId : '',
  );
  const [items, setItems] = useState<GRNItem[]>(() => linesOf(initialOrderId));
  const order = open.find((o) => o.id === orderId);
  const needsWarehouse = items.some((i) => i.product_id && i.received_qty > 0);

  function pickOrder(id: string) {
    setOrderId(id);
    setItems(linesOf(id));
  }

  function updateItem(i: number, patch: Partial<GRNItem>) {
    setItems((prev) => prev.map((item, idx) => (idx === i ? { ...item, ...patch } : item)));
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!order) return;
    setSaving(true);
    setError('');
    const fd = new FormData(e.currentTarget);
    const warehouse = warehouses.find((w) => w.id === fd.get('warehouse_id'));
    try {
      await send('POST', '/grn', {
        po_id: order.id,
        po_number: poNumber(order),
        received_date: (fd.get('received_date') as string) || today(),
        ...(warehouse ? { warehouse_id: warehouse.id, warehouse_name: warehouse.data.name } : {}),
        notes: (fd.get('notes') as string) || undefined,
        items: items.map(({ already: _already, product_id, ...item }) => ({
          ...item,
          ...(product_id ? { product_id } : {}),
        })),
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record the receipt');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-black/30" onClick={onClose} />
      <div className="relative bg-white w-full max-w-xl h-full overflow-y-auto shadow-xl flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
          <h2 className="text-base font-semibold text-gray-900">Record GRN</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X size={18} />
          </button>
        </div>
        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 px-6 py-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">Purchase Order *</label>
            <select
              required
              value={orderId}
              onChange={(e) => pickOrder(e.target.value)}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 bg-white"
            >
              <option value="">Select an order</option>
              {open.map((o) => (
                <option key={o.id} value={o.id}>
                  {poNumber(o)}
                  {o.data.vendor_name ? `, ${o.data.vendor_name}` : ''}
                </option>
              ))}
            </select>
            {open.length === 0 && (
              <p className="text-xs text-gray-500 mt-1">
                No approved orders are waiting for goods. Approve a{' '}
                <Link href="/dashboard/purchasing/orders" className="underline">
                  purchase order
                </Link>{' '}
                first.
              </p>
            )}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">Received Date</label>
              <input
                name="received_date"
                type="date"
                defaultValue={today()}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-700 mb-1">
                Warehouse{needsWarehouse ? ' *' : ''}
              </label>
              <select
                name="warehouse_id"
                required={needsWarehouse}
                defaultValue={warehouses.length === 1 ? warehouses[0]?.id : ''}
                className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-gray-900 bg-white"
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
                  to put goods into stock.
                </p>
              )}
            </div>
          </div>

          {items.length > 0 && (
            <div>
              <p className="text-xs font-medium text-gray-700 mb-2">Items</p>
              <div className="space-y-3">
                {items.map((item, i) => (
                  <div key={i} className="grid grid-cols-12 gap-2 items-end">
                    <div className="col-span-7">
                      <p className="text-sm text-gray-800">{item.product_name}</p>
                      <p className="text-xs text-gray-400 mb-1">
                        {item.ordered_qty} ordered, {item.already} already received
                      </p>
                      <select
                        aria-label={`Stock product for ${item.product_name}`}
                        value={item.product_id}
                        onChange={(e) => updateItem(i, { product_id: e.target.value })}
                        className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-xs outline-none focus:ring-2 focus:ring-gray-900 bg-white"
                      >
                        <option value="">Do not add to stock</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            Add to stock: {p.data.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="col-span-5">
                      <p className="text-xs text-gray-400 mb-1">Received now</p>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        value={item.received_qty}
                        onChange={(e) =>
                          updateItem(i, { received_qty: parseFloat(e.target.value) || 0 })
                        }
                        className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-sm outline-none focus:ring-2 focus:ring-gray-900"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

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
              {saving ? 'Saving…' : 'Record GRN'}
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

function GRNRow({ grn }: { grn: GRN }) {
  const [expanded, setExpanded] = useState(false);
  const d = grn.data;
  const items = d.items ?? [];

  return (
    <>
      <tr className="border-b border-gray-50 last:border-0 hover:bg-gray-50/50">
        <td className="px-4 py-3">
          <button
            onClick={() => setExpanded(!expanded)}
            className="flex items-center gap-1 text-gray-400 hover:text-gray-700"
          >
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        </td>
        <td className="px-4 py-3 font-mono text-xs text-gray-700">
          {d.number ?? grn.id.slice(0, 8).toUpperCase()}
        </td>
        <td className="px-4 py-3 font-mono text-xs text-gray-500">{d.po_number ?? '-'}</td>
        <td className="px-4 py-3 text-gray-700">{d.vendor_name ?? '-'}</td>
        <td className="px-4 py-3">
          <span className="text-xs text-gray-600">{d.warehouse_name ?? '-'}</span>
        </td>
        <td className="px-4 py-3 text-xs text-gray-500">{fmtDate(d.received_date)}</td>
        <td className="px-4 py-3 text-xs text-gray-500">{items.length} item(s)</td>
      </tr>
      {expanded && items.length > 0 && (
        <tr className="bg-gray-50/50">
          <td colSpan={7} className="px-8 py-3">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-gray-400">
                  <th className="text-left pb-2 font-medium">Description</th>
                  <th className="text-right pb-2 font-medium">Ordered</th>
                  <th className="text-right pb-2 font-medium">Received</th>
                  <th className="text-right pb-2 font-medium">Variance</th>
                </tr>
              </thead>
              <tbody>
                {items.map((item, i) => {
                  const variance = item.received_qty - item.ordered_qty;
                  return (
                    <tr key={i} className="border-t border-gray-100">
                      <td className="py-1.5 text-gray-700">{item.product_name}</td>
                      <td className="py-1.5 text-right text-gray-600">{item.ordered_qty}</td>
                      <td className="py-1.5 text-right text-gray-600">{item.received_qty}</td>
                      <td
                        className={`py-1.5 text-right font-medium ${variance < 0 ? 'text-red-500' : variance > 0 ? 'text-green-600' : 'text-gray-400'}`}
                      >
                        {variance > 0 ? `+${variance}` : variance}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </td>
        </tr>
      )}
    </>
  );
}

export function GRNClient({
  grns,
  orders,
  products,
  warehouses,
}: {
  grns: GRN[];
  orders: PurchaseOrder[];
  products: ProductOption[];
  warehouses: WarehouseOption[];
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [, startTransition] = useTransition();
  const [showNew, setShowNew] = useState(searchParams.get('new') === 'true');

  const thisMonth = today().slice(0, 7);
  const waiting = orders.filter((o) =>
    ['approved', 'ordered', 'partial_received'].includes(o.data.status ?? 'draft'),
  );

  return (
    <div className="px-8 py-8 max-w-7xl">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Goods Received Notes</h1>
          <p className="text-sm text-gray-500 mt-0.5">
            Track goods received against purchase orders
          </p>
        </div>
        <button
          onClick={() => setShowNew(true)}
          className="flex items-center gap-1.5 bg-gray-900 text-white text-sm px-4 py-2 rounded-lg hover:bg-gray-700 transition-colors"
        >
          <Plus size={15} />
          Record GRN
        </button>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-4 gap-4 mb-6">
        {[
          { label: 'Total GRNs', value: grns.length },
          {
            label: 'Received This Month',
            value: grns.filter((g) => g.data.received_date?.startsWith(thisMonth)).length,
          },
          { label: 'Orders Awaiting Goods', value: waiting.length },
          {
            label: 'Partly Received Orders',
            value: waiting.filter((o) => o.data.status === 'partial_received').length,
          },
        ].map((s) => (
          <div key={s.label} className="bg-white border border-gray-200 rounded-xl shadow-sm p-4">
            <p className="text-xs text-gray-500 mb-1">{s.label}</p>
            <p className="text-2xl font-bold text-gray-900">{s.value}</p>
          </div>
        ))}
      </div>

      {grns.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-8 py-16 text-center">
          <p className="text-gray-400 text-sm">No goods received notes yet.</p>
        </div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50">
                <th className="px-4 py-3 w-8" />
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">GRN #</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">PO #</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Vendor</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Warehouse</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                  Received Date
                </th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Items</th>
              </tr>
            </thead>
            <tbody>
              {grns.map((grn) => (
                <GRNRow key={grn.id} grn={grn} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {showNew && (
        <RecordGRNSlideOver
          grns={grns}
          orders={orders}
          products={products}
          warehouses={warehouses}
          initialOrderId={searchParams.get('poId') ?? ''}
          onClose={() => setShowNew(false)}
          onSaved={() =>
            startTransition(() => {
              router.refresh();
            })
          }
        />
      )}
    </div>
  );
}
