import Link from 'next/link';
import { EditProductToggle } from './_components.js';
import type { ProductRecord } from '../_components.js';
import type { MovementRecord } from '../../movements/_components.js';
import { fmtDate, money } from '../../_shared.js';
import { LoadError, baseCurrency, load } from '../../_server.js';

interface StockLevel {
  warehouseId: string;
  warehouseName: string | null;
  quantity: number;
}

function StatusBadge({ status }: { status?: string | undefined }) {
  if ((status ?? 'active') === 'active')
    return (
      <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-green-50 text-green-700">
        Active
      </span>
    );
  return (
    <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-gray-100 text-gray-500">
      Inactive
    </span>
  );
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

export default async function ProductDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const productId = encodeURIComponent(id);
  const [recordRes, movementsRes, stockRes, currency] = await Promise.all([
    load<ProductRecord | null>(`/inventory/products/${productId}`, null),
    load<MovementRecord[]>(`/inventory/movements?productId=${productId}`, []),
    load<StockLevel[]>(`/inventory/stock?productId=${productId}`, []),
    baseCurrency(),
  ]);
  const record = recordRes.data;
  const movements = movementsRes.data;

  if (!record) {
    return (
      <div className="px-8 py-8">
        <p className="text-gray-500 text-sm">{recordRes.error ?? 'Product not found.'}</p>
        <Link
          href="/dashboard/inventory/products"
          className="mt-4 inline-block text-sm text-gray-600 hover:text-gray-900"
        >
          ← Back to products
        </Link>
      </div>
    );
  }

  const d = record.data;
  const price = d.unit_price;
  const cost = d.cost_price;

  return (
    <>
      <LoadError errors={[movementsRes.error, stockRes.error]} />
      <div className="px-8 py-8 max-w-5xl">
        <div className="mb-4">
          <Link
            href="/dashboard/inventory/products"
            className="text-xs text-gray-400 hover:text-gray-700"
          >
            ← Products
          </Link>
        </div>

        {/* Header */}
        <div className="flex items-start justify-between mb-6">
          <div>
            <div className="flex items-center gap-3">
              <h1 className="text-2xl font-semibold text-gray-900">{d.name || 'Product'}</h1>
              <StatusBadge status={d.status} />
            </div>
            {d.sku && <p className="text-sm text-gray-500 font-mono mt-0.5">{d.sku}</p>}
          </div>
          <div className="flex items-center gap-2">
            <Link
              href={`/dashboard/inventory/movements?new=true&productId=${id}`}
              className="text-sm px-4 py-2 rounded-lg border border-gray-200 text-gray-700 hover:bg-gray-50 transition-colors"
            >
              Record Movement
            </Link>
            <EditProductToggle productId={id} data={d} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-6">
          {/* Left: Details */}
          <div className="space-y-4">
            <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
              <div className="px-5 py-3 border-b border-gray-100 bg-gray-50">
                <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                  Details
                </h2>
              </div>
              <dl className="divide-y divide-gray-50">
                {[
                  { label: 'SKU', value: d.sku },
                  { label: 'Category', value: d.category },
                  { label: 'Price', value: price != null ? money(price, currency) : undefined },
                  { label: 'Cost', value: cost != null ? money(cost, currency) : undefined },
                  { label: 'Stock Qty', value: String(record.stock) },
                  { label: 'Reorder Level', value: d.reorder_level?.toString() },
                  {
                    label: 'Held in',
                    value: stockRes.data
                      .map((l) => `${l.warehouseName ?? 'No warehouse'}: ${l.quantity}`)
                      .join(', '),
                  },
                ].map(({ label, value }) => (
                  <div key={label} className="px-5 py-3 flex items-center gap-4">
                    <dt className="text-xs text-gray-500 w-28 shrink-0">{label}</dt>
                    <dd className="text-sm text-gray-900">
                      {value || <span className="text-gray-300">-</span>}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
            {d.description && (
              <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
                <div className="px-5 py-3 border-b border-gray-100 bg-gray-50">
                  <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                    Description
                  </h2>
                </div>
                <p className="px-5 py-4 text-sm text-gray-700 whitespace-pre-wrap">
                  {d.description}
                </p>
              </div>
            )}
          </div>

          {/* Right: Movements + AI Insights */}
          <div className="space-y-4">
            <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
              <div className="px-5 py-3 border-b border-gray-100 bg-gray-50">
                <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                  Recent Movements
                </h2>
              </div>
              {movements.length === 0 ? (
                <p className="px-5 py-4 text-sm text-gray-400">No movements recorded.</p>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-50 bg-gray-50/50">
                      <th className="text-left px-4 py-2 text-xs font-medium text-gray-500">
                        Type
                      </th>
                      <th className="text-right px-4 py-2 text-xs font-medium text-gray-500">
                        Qty
                      </th>
                      <th className="text-left px-4 py-2 text-xs font-medium text-gray-500">
                        Date
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {movements.slice(0, 10).map((mv) => {
                      const md = mv.data;
                      return (
                        <tr key={mv.id} className="border-b border-gray-50 last:border-0">
                          <td className="px-4 py-2.5">
                            <MovementTypeBadge type={md.type} />
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold text-gray-900">
                            {md.quantity ?? 0}
                          </td>
                          <td className="px-4 py-2.5 text-xs text-gray-400">
                            {fmtDate(mv.createdAt)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
