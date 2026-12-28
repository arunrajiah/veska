import { OrdersClient } from './_components.js';
import type { OrderRecord } from './_orders.js';
import type { ProductOption } from '../../inventory/_shared.js';
import { LoadError, baseCurrency, load } from '../../inventory/_server.js';

export default async function SalesOrdersPage() {
  const [orders, products, currency] = await Promise.all([
    load<OrderRecord[]>('/sales/orders', []),
    load<ProductOption[]>('/inventory/products', []),
    baseCurrency(),
  ]);
  return (
    <>
      <LoadError errors={[orders.error, products.error]} />
      <OrdersClient orders={orders.data} products={products.data} currency={currency} />
    </>
  );
}
