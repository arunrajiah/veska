import Link from 'next/link';
import { PurchasingVendorDetailClient } from './_components.js';
import type { PurchasingVendor } from '../_components.js';
import type { PurchaseOrder } from '../../orders/_components.js';
import { LoadError, baseCurrency, load } from '../../../inventory/_server.js';

export default async function PurchasingVendorDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  const [vendor, orders, currency] = await Promise.all([
    load<PurchasingVendor | null>(`/purchasing/vendors/${encodeURIComponent(id)}`, null),
    load<PurchaseOrder[]>(`/purchasing/orders?vendorId=${encodeURIComponent(id)}`, []),
    baseCurrency(),
  ]);

  if (!vendor.data) {
    return (
      <div className="px-8 py-8">
        <p className="text-gray-500">{vendor.error ?? 'Vendor not found.'}</p>
        <Link
          href="/dashboard/purchasing/vendors"
          className="text-sm text-gray-600 hover:text-gray-900 mt-2 inline-block"
        >
          ← Back to vendors
        </Link>
      </div>
    );
  }

  return (
    <>
      <LoadError errors={[orders.error]} />
      <PurchasingVendorDetailClient vendor={vendor.data} orders={orders.data} currency={currency} />
    </>
  );
}
