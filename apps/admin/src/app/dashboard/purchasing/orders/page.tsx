import { OrdersClient } from './_components.js';
import type { PurchaseOrder, VendorOption } from './_components.js';
import type { ProductOption } from '../../inventory/_shared.js';
import { LoadError, baseCurrency, load } from '../../inventory/_server.js';

export default async function PurchaseOrdersPage() {
  const [orders, vendors, products, currency] = await Promise.all([
    load<PurchaseOrder[]>('/purchasing/orders', []),
    load<VendorOption[]>('/purchasing/vendors', []),
    load<ProductOption[]>('/inventory/products', []),
    baseCurrency(),
  ]);

  return (
    <>
      <LoadError errors={[orders.error, vendors.error, products.error]} />
      <OrdersClient
        orders={orders.data}
        vendors={vendors.data}
        products={products.data}
        currency={currency}
      />
    </>
  );
}
