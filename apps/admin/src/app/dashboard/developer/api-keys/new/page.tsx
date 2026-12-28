import { redirect } from 'next/navigation';

// Keys are created from a panel on the list page.
export default function NewApiKeyPage() {
  redirect('/dashboard/developer/api-keys');
}
