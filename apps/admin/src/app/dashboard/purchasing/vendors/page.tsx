import { PurchasingVendorsClient } from './_components.js';
import type { PurchasingVendor } from './_components.js';
import { LoadError, baseCurrency, load } from '../../inventory/_server.js';

export default async function PurchasingVendorsPage() {
  const [vendors, currency] = await Promise.all([
    load<PurchasingVendor[]>('/purchasing/vendors', []),
    baseCurrency(),
  ]);

  return (
    <>
      <LoadError errors={[vendors.error]} />
      <PurchasingVendorsClient vendors={vendors.data} currency={currency} />
    </>
  );
}
