import { GRNClient } from './_components.js';
import type { GRN } from './_components.js';
import type { PurchaseOrder } from '../orders/_components.js';
import type { ProductOption, WarehouseOption } from '../../inventory/_shared.js';
import { LoadError, load } from '../../inventory/_server.js';

export default async function GRNListPage() {
  const [grns, orders, products, warehouses] = await Promise.all([
    load<GRN[]>('/grn', []),
    load<PurchaseOrder[]>('/purchasing/orders', []),
    load<ProductOption[]>('/inventory/products', []),
    load<WarehouseOption[]>('/inventory/warehouses', []),
  ]);

  return (
    <>
      <LoadError errors={[grns.error, orders.error, products.error, warehouses.error]} />
      <GRNClient
        grns={grns.data}
        orders={orders.data}
        products={products.data}
        warehouses={warehouses.data}
      />
    </>
  );
}
