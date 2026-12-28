import Link from 'next/link';
import { StatusDropdown } from './_components.js';
import type { OrderRecord } from '../_orders.js';
import { baseCurrency, load } from '../../../inventory/_server.js';
import { SO_STATUS_COLORS, fmtDate, money } from '../../../inventory/_shared.js';

export default async function SalesOrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [{ data: record, error }, currency] = await Promise.all([
    load<OrderRecord | null>(`/sales/orders/${encodeURIComponent(id)}`, null),
    baseCurrency(),
  ]);

  if (!record) {
    return (
      <div className="px-8 py-8">
        <p className="text-gray-500 text-sm">{error ?? 'Order not found.'}</p>
        <Link
          href="/dashboard/sales/orders"
          className="mt-4 inline-block text-sm text-gray-600 hover:text-gray-900"
        >
          ← Back to orders
        </Link>
      </div>
    );
  }

  const d = record.data;
  const orderNum = d.number ?? record.id.slice(0, 8).toUpperCase();
  const status = d.status ?? 'draft';
  const items = d.items ?? [];
  const total = d.total ?? 0;

  return (
    <div className="px-8 py-8 max-w-5xl">
      <div className="mb-4">
        <Link href="/dashboard/sales/orders" className="text-xs text-gray-400 hover:text-gray-700">
          ← Sales Orders
        </Link>
      </div>

      {/* Header */}
      <div className="flex items-center gap-3 mb-6">
        <h1 className="text-2xl font-semibold text-gray-900 font-mono">{orderNum}</h1>
        <span
          className={`text-xs px-2.5 py-1 rounded-full font-medium capitalize ${SO_STATUS_COLORS[status] ?? 'bg-gray-100 text-gray-600'}`}
        >
          {status}
        </span>
        <span className="text-sm text-gray-500">{d.customer_name || '-'}</span>
      </div>

      <div className="grid grid-cols-3 gap-6">
        {/* Main content */}
        <div className="col-span-2 space-y-5">
          {/* Order info */}
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-6">
            <div className="grid grid-cols-2 gap-x-8 gap-y-4 text-sm mb-6">
              <div>
                <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-1">
                  Customer
                </p>
                <p className="text-gray-800">{d.customer_name || '-'}</p>
              </div>
              <div>
                <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-1">
                  Order Date
                </p>
                <p className="text-gray-800">{fmtDate(d.order_date)}</p>
              </div>
              <div>
                <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-1">
                  Delivery Date
                </p>
                <p className="text-gray-800">{fmtDate(d.delivery_date)}</p>
              </div>
              {d.shipping_address && (
                <div>
                  <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-1">
                    Shipping Address
                  </p>
                  <p className="text-gray-600 whitespace-pre-line">{d.shipping_address}</p>
                </div>
              )}
            </div>

            {/* Items table */}
            {items.length > 0 && (
              <div>
                <p className="text-xs font-medium text-gray-500 uppercase tracking-wider mb-3">
                  Order Items
                </p>
                <div className="border border-gray-100 rounded-lg overflow-hidden">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="bg-gray-50 border-b border-gray-100">
                        <th className="text-left px-4 py-2 text-xs font-medium text-gray-500">
                          Product
                        </th>
                        <th className="text-right px-4 py-2 text-xs font-medium text-gray-500">
                          Qty
                        </th>
                        <th className="text-right px-4 py-2 text-xs font-medium text-gray-500">
                          Unit Price
                        </th>
                        <th className="text-right px-4 py-2 text-xs font-medium text-gray-500">
                          Total
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((item, i) => {
                        const lineTotal = (item.quantity ?? 0) * (item.unit_price ?? 0);
                        return (
                          <tr key={i} className="border-b border-gray-50 last:border-0">
                            <td className="px-4 py-2.5 text-gray-700">
                              {item.description || `Item ${i + 1}`}
                            </td>
                            <td className="px-4 py-2.5 text-right text-gray-600">
                              {item.quantity ?? 0}
                            </td>
                            <td className="px-4 py-2.5 text-right text-gray-600">
                              {money(item.unit_price, currency)}
                            </td>
                            <td className="px-4 py-2.5 text-right font-medium text-gray-800">
                              {money(lineTotal, currency)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot>
                      <tr className="border-t border-gray-200 bg-gray-50">
                        <td
                          colSpan={3}
                          className="px-4 py-2.5 text-sm font-semibold text-gray-700 text-right"
                        >
                          Total
                        </td>
                        <td className="px-4 py-2.5 text-right text-sm font-bold text-gray-900">
                          {money(total, currency)}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Sidebar: Actions */}
        <div className="space-y-4">
          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-4">
            <StatusDropdown orderId={record.id} currentStatus={status} />
          </div>

          <div className="bg-white border border-gray-200 rounded-xl shadow-sm p-4">
            <p className="text-xs font-medium text-gray-400 uppercase tracking-wider mb-3">
              Order Summary
            </p>
            <div className="space-y-1.5 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-500">Items</span>
                <span className="font-medium text-gray-900">{items.length}</span>
              </div>
              <div className="flex justify-between border-t border-gray-100 pt-1.5">
                <span className="font-semibold text-gray-700">Total</span>
                <span className="font-bold text-gray-900">{money(total, currency)}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
