'use client';

import { useEffect, useState } from 'react';

/** A date in the reader's own time zone. Filled in after load, because the server does not know that zone. */
export function LocalTime({ value, dateOnly }: { value?: string | null; dateOnly?: boolean }) {
  const [text, setText] = useState('');
  useEffect(() => {
    if (!value) return;
    const d = new Date(value);
    setText(dateOnly ? d.toLocaleDateString() : d.toLocaleString());
  }, [value, dateOnly]);
  return <>{value ? text : '—'}</>;
}
