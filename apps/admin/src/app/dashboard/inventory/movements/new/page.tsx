import { redirect } from 'next/navigation';

export default function Page() {
  redirect('/dashboard/inventory/movements?new=true');
}
