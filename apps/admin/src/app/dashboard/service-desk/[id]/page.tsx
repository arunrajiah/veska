import Link from 'next/link';
import { load, loadPeople } from '../_load';
import type { ServiceDeskItem } from '../page.js';
import { ServiceDeskDetailClient } from './_components.js';

export interface ServiceDeskDetail extends ServiceDeskItem {
  comments: {
    id: string;
    content: string;
    authorId: string;
    authorName: string | null;
    createdAt: string;
  }[];
}

export default async function ServiceDeskDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const [{ data: item, error, status }, people] = await Promise.all([
    load<ServiceDeskDetail>(`/service-desk/tickets/${encodeURIComponent(id)}`),
    loadPeople(),
  ]);

  if (!item) {
    return (
      <div className="px-8 py-8 max-w-4xl">
        <Link href="/dashboard/service-desk" className="text-xs text-gray-400 hover:text-gray-700">
          ← Service Desk
        </Link>
        <p className="text-gray-500 text-sm mt-4">{status === 404 ? 'Request not found.' : error}</p>
      </div>
    );
  }

  return <ServiceDeskDetailClient item={item} people={people} />;
}
