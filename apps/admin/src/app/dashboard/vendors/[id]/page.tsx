import { redirect } from 'next/navigation';

// There is one vendor list and one vendor page, under Purchasing.
export default async function VendorDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/dashboard/purchasing/vendors/${encodeURIComponent(id)}`);
}
