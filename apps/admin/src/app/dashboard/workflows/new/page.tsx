import { redirect } from 'next/navigation';

/** Workflows are created and edited on the main screen. */
export default function Page() {
  redirect('/dashboard/workflows');
}
