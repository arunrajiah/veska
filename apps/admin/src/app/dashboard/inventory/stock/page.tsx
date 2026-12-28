import { LoadError, load } from '../_server.js';
import { fmtDate } from '../_shared.js';

interface StockLevel {
  productId: string;
  productName: string | null;
  sku: string | null;
  warehouseId: string;
  warehouseName: string | null;
  quantity: number;
  reorderLevel: number | null;
  lastUpdated: string;
}

function StockStatusBadge({ qty, reorder }: { qty: number; reorder: number | null }) {
  if (qty <= 0)
    return (
      <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-red-100 text-red-700">
        Out of stock
      </span>
    );
  if (reorder != null && qty <= reorder)
    return (
      <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-yellow-50 text-yellow-700">
        Low
      </span>
    );
  return (
    <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-green-50 text-green-700">
      OK
    </span>
  );
}

export default async function StockPage() {
  const { data: levels, error } = await load<StockLevel[]>('/inventory/stock', []);

  return (
    <>
      <LoadError errors={[error]} />
      <div className="px-8 py-8 max-w-6xl">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-semibold text-gray-900">Stock Levels</h1>
            <p className="text-sm text-gray-500 mt-0.5">{levels.length} entries</p>
          </div>
        </div>

        {levels.length === 0 ? (
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm px-8 py-16 text-center">
            <p className="text-gray-400 text-sm">
              No stock data yet. Record movements to see stock levels.
            </p>
          </div>
        ) : (
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50">
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Product</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                    Warehouse
                  </th>
                  <th className="text-right px-4 py-3 text-xs font-medium text-gray-500">
                    Quantity
                  </th>
                  <th className="text-right px-4 py-3 text-xs font-medium text-gray-500">
                    Reorder Level
                  </th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">Status</th>
                  <th className="text-left px-4 py-3 text-xs font-medium text-gray-500">
                    Last Updated
                  </th>
                </tr>
              </thead>
              <tbody>
                {levels.map((s) => {
                  const low = s.quantity <= (s.reorderLevel ?? 0);
                  return (
                    <tr
                      key={`${s.productId}::${s.warehouseId}`}
                      className="border-b border-gray-50 last:border-0 hover:bg-gray-50/50"
                    >
                      <td className="px-4 py-3">
                        <p className="font-medium text-gray-900">
                          {s.productName || s.productId || '-'}
                        </p>
                        {s.sku && <p className="text-xs text-gray-400 font-mono">{s.sku}</p>}
                      </td>
                      <td className="px-4 py-3 text-gray-600">
                        {s.warehouseName || 'No warehouse'}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-semibold ${low ? 'text-red-600' : 'text-gray-900'}`}
                      >
                        {s.quantity}
                      </td>
                      <td className="px-4 py-3 text-right text-gray-400">
                        {s.reorderLevel ?? '-'}
                      </td>
                      <td className="px-4 py-3">
                        <StockStatusBadge qty={s.quantity} reorder={s.reorderLevel} />
                      </td>
                      <td className="px-4 py-3 text-xs text-gray-400">{fmtDate(s.lastUpdated)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
