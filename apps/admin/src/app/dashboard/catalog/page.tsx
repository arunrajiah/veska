import { CatalogClient } from './_components.js';
import type { ProductRow } from './_components.js';
import { LoadError, baseCurrency, load } from '../inventory/_server.js';

export default async function CatalogPage() {
  const [products, currency] = await Promise.all([
    load<ProductRow[]>('/catalog/products', []),
    baseCurrency(),
  ]);
  return (
    <>
      <LoadError errors={[products.error]} />
      <CatalogClient initialProducts={products.data} currency={currency} />
    </>
  );
}
