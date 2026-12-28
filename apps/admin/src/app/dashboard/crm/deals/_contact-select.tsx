'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { errorText } from '../../settings/_errors';

interface Option {
  id: string;
  data: { name?: string | null; email?: string | null };
}

/** Pick the contact a deal belongs to. The current contact stays listed even when it is not among the newest. */
export function ContactSelect({
  value,
  currentName,
  onChange,
}: {
  value: string;
  currentName?: string;
  onChange: (id: string) => void;
}) {
  const [contacts, setContacts] = useState<Option[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    apiFetch<Option[]>('/crm/contacts?limit=200')
      .then(setContacts)
      .catch((err) => setError(errorText(err, 'Could not load contacts.')));
  }, []);

  return (
    <div>
      <label className="block text-xs font-medium text-gray-500 mb-1">Contact</label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300"
      >
        <option value="">No contact</option>
        {value && !contacts.some((c) => c.id === value) && (
          <option value={value}>{currentName || 'Current contact'}</option>
        )}
        {contacts.map((c) => (
          <option key={c.id} value={c.id}>
            {c.data.name || c.data.email || 'Unnamed'}
          </option>
        ))}
      </select>
      {error && <p className="text-xs text-red-600 mt-1">{error}</p>}
    </div>
  );
}
