import { WarehousesClient } from './_components.js';
import type { WarehouseRecord } from './_components.js';
import { LoadError, load } from '../_server.js';

export default async function WarehousesPage() {
  const { data, error } = await load<WarehouseRecord[]>('/inventory/warehouses', []);
  return (
    <>
      <LoadError errors={[error]} />
      <WarehousesClient warehouses={data} />
    </>
  );
}
