import { redirect } from 'next/navigation';

// Webhooks are created from a panel on the list page.
export default function NewWebhookPage() {
  redirect('/dashboard/developer/webhooks');
}
