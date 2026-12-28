import Link from 'next/link';
import type { Route } from 'next';
import { LoadError, baseCurrency, load } from './_server.js';
import { fmtDate, money } from './_shared.js';
import type { ProductRecord } from './products/_components.js';
import type { WarehouseRecord } from './warehouses/_components.js';
import type { MovementRecord } from './movements/_components.js';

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

export default async function InventoryDashboard() {
  const [productsRes, warehousesRes, movementsRes, currency] = await Promise.all([
    load<ProductRecord[]>('/inventory/products', []),
    load<WarehouseRecord[]>('/inventory/warehouses', []),
    load<MovementRecord[]>('/inventory/movements', []),
    baseCurrency(),
  ]);
  const products = productsRes.data;

  const totalProducts = products.length;
  // Only products with a reorder level can be low
  const lowStockItems = products.filter(
    (p) => p.data.reorder_level != null && p.stock <= p.data.reorder_level,
  );
  const totalValue = products.reduce((sum, p) => sum + Number(p.data.cost_price ?? 0) * p.stock, 0);
  // Newest first from the API
  const recentMovements = movementsRes.data.slice(0, 5);

  return (
    <>
      <LoadError errors={[productsRes.error, warehousesRes.error, movementsRes.error]} />
      <div className="px-8 py-8 max-w-6xl">
        <div className="mb-6">
          <h1 className="text-2xl font-semibold text-gray-900">Inventory Overview</h1>
          <p className="text-sm text-gray-500 mt-0.5">Inventory management at a glance</p>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-4 gap-4 mb-8">
          {[
            {
              label: 'Total Products',
              value: totalProducts,
              href: '/dashboard/inventory/products' as Route,
            },
            {
              label: 'Low Stock Items',
              value: lowStockItems.length,
              href: '/dashboard/inventory/stock' as Route,
            },
            {
              label: 'Stock Value at Cost',
              value: money(totalValue, currency),
              href: '/dashboard/inventory/products' as Route,
            },
            {
              label: 'Warehouses',
              value: warehousesRes.data.length,
              href: '/dashboard/inventory/warehouses' as Route,
            },
          ].map((s) => (
            <Link
              key={s.label}
              href={s.href}
              className="bg-white border border-gray-200 rounded-xl shadow-sm p-4 hover:shadow-md transition-shadow"
            >
              <p className="text-xs text-gray-500 mb-1">{s.label}</p>
              <p className="text-2xl font-bold text-gray-900">{s.value}</p>
            </Link>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-6">
          {/* Low Stock Alerts */}
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
            <div className="px-5 py-3 border-b border-gray-100 bg-gray-50 flex items-center justify-between">
              <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                Low Stock Alerts
              </h2>
              <Link
                href="/dashboard/inventory/stock"
                className="text-xs text-indigo-600 hover:text-indigo-800"
              >
                View all →
              </Link>
            </div>
            {lowStockItems.length === 0 ? (
              <p className="px-5 py-4 text-sm text-gray-400">
                No product is at or below its reorder level.
              </p>
            ) : (
              <table className="w-full text-sm">
                <tbody>
                  {lowStockItems.slice(0, 8).map((prod) => {
                    const qty = prod.stock;
                    const reorder = prod.data.reorder_level ?? 0;
                    return (
                      <tr
                        key={prod.id}
                        className="border-b border-gray-50 last:border-0 bg-red-50/50 hover:bg-red-50"
                      >
                        <td className="px-4 py-3">
                          <Link
                            href={`/dashboard/inventory/products/${prod.id}`}
                            className="font-medium text-gray-900 hover:underline"
                          >
                            {prod.data.name || '-'}
                          </Link>
                          {prod.data.sku && (
                            <p className="text-xs text-gray-400 font-mono">{prod.data.sku}</p>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <span className="font-semibold text-red-600">{qty}</span>
                          <span className="text-xs text-gray-400 ml-1">/ {reorder} reorder</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* Recent Movements */}
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
            <div className="px-5 py-3 border-b border-gray-100 bg-gray-50 flex items-center justify-between">
              <h2 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">
                Recent Movements
              </h2>
              <Link
                href="/dashboard/inventory/movements"
                className="text-xs text-indigo-600 hover:text-indigo-800"
              >
                View all →
              </Link>
            </div>
            {recentMovements.length === 0 ? (
              <p className="px-5 py-4 text-sm text-gray-400">No movements recorded yet.</p>
            ) : (
              <table className="w-full text-sm">
                <tbody>
                  {recentMovements.map((mv) => {
                    const d = mv.data;
                    return (
                      <tr
                        key={mv.id}
                        className="border-b border-gray-50 last:border-0 hover:bg-gray-50/50"
                      >
                        <td className="px-4 py-3">
                          <p className="font-medium text-gray-900">
                            {d.product_name || d.product_id || '-'}
                          </p>
                          <p className="text-xs text-gray-400">{fmtDate(mv.createdAt)}</p>
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="flex items-center justify-end gap-2">
                            <MovementTypeBadge type={d.type} />
                            <span className="font-semibold text-gray-900">{d.quantity ?? 0}</span>
                          </div>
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
    </>
  );
}
