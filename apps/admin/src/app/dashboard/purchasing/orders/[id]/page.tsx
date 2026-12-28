import Link from 'next/link';
import { OrderDetailClient } from './_components.js';
import type { PurchaseOrder } from '../_components.js';
import type { GRN } from '../../grn/_components.js';
import { LoadError, baseCurrency, load } from '../../../inventory/_server.js';

export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const [order, grns, currency] = await Promise.all([
    load<PurchaseOrder | null>(`/purchasing/orders/${encodeURIComponent(id)}`, null),
    load<GRN[]>(`/grn?poId=${encodeURIComponent(id)}`, []),
    baseCurrency(),
  ]);

  if (!order.data) {
    return (
      <div className="px-8 py-8">
        <p className="text-gray-500">{order.error ?? 'Purchase order not found.'}</p>
        <Link
          href="/dashboard/purchasing/orders"
          className="text-sm text-gray-600 hover:text-gray-900 mt-2 inline-block"
        >
          ← Back to orders
        </Link>
      </div>
    );
  }

  return (
    <>
      <LoadError errors={[grns.error]} />
      <OrderDetailClient order={order.data} grns={grns.data} currency={currency} />
    </>
  );
}
