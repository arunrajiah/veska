import { redirect } from 'next/navigation';

export default function Page() {
  redirect('/dashboard/inventory/products?new=true');
}
