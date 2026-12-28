import { apiFetch } from '@/lib/api.js';
import { ContactsTable } from './_components.js';
import { errorText } from '../../settings/_errors.js';

interface ContactRecord {
  id: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export default async function ContactsPage() {
  let contacts: ContactRecord[] = [];
  let error = '';
  try {
    contacts = await apiFetch<ContactRecord[]>('/api/v1/crm/contacts?limit=200', '');
  } catch (err) {
    error = errorText(err, 'Could not load contacts.');
  }

  return (
    <div className="px-4 py-8 max-w-6xl">
      {error && (
        <p className="mb-4 text-sm text-red-600 bg-red-50 border border-red-200 px-3 py-2 rounded-lg">{error}</p>
      )}
      <ContactsTable initialContacts={contacts} />
    </div>
  );
}
