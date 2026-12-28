import { MovementsClient } from './_components.js';
import type { MovementRecord } from './_components.js';
import type { ProductOption, WarehouseOption } from '../_shared.js';
import { LoadError, load } from '../_server.js';

export default async function MovementsPage() {
  const [movements, products, warehouses] = await Promise.all([
    load<MovementRecord[]>('/inventory/movements', []),
    load<ProductOption[]>('/inventory/products', []),
    load<WarehouseOption[]>('/inventory/warehouses', []),
  ]);
  return (
    <>
      <LoadError errors={[movements.error, products.error, warehouses.error]} />
      <MovementsClient
        movements={movements.data}
        products={products.data}
        warehouses={warehouses.data}
      />
    </>
  );
}
