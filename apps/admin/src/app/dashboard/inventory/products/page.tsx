import { ProductsClient } from './_components.js';
import type { ProductRecord } from './_components.js';
import type { WarehouseOption } from '../_shared.js';
import { LoadError, baseCurrency, load } from '../_server.js';

export default async function ProductsPage() {
  const [products, warehouses, currency] = await Promise.all([
    load<ProductRecord[]>('/inventory/products', []),
    load<WarehouseOption[]>('/inventory/warehouses', []),
    baseCurrency(),
  ]);
  return (
    <>
      <LoadError errors={[products.error, warehouses.error]} />
      <ProductsClient products={products.data} warehouses={warehouses.data} currency={currency} />
    </>
  );
}
