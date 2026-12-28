import { redirect } from 'next/navigation';

export default function Page() {
  redirect('/dashboard/inventory/warehouses?new=true');
}
