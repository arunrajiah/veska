import Link from 'next/link';
import { load, loadPeople } from '../../service-desk/_load';
import { RoomDetailClient, type Room } from './_components.js';

interface Props {
  params: Promise<{ id: string }>;
}

export default async function RoomDetailPage({ params }: Props) {
  const { id } = await params;
  const [{ data: room, error, status }, people] = await Promise.all([
    load<Room>(`/rooms/${encodeURIComponent(id)}`),
    loadPeople(),
  ]);

  if (!room) {
    return (
      <div className="px-8 py-8 max-w-4xl">
        <Link href="/dashboard/rooms" className="text-xs text-gray-400 hover:text-gray-700">
          ← Rooms
        </Link>
        <p className="text-gray-500 text-sm mt-4">{status === 404 ? 'Room not found.' : error}</p>
      </div>
    );
  }

  return <RoomDetailClient room={room} people={people} />;
}
