import { redirect } from 'next/navigation';

export default async function PayrollRunRedirect({ params }: { params: Promise<{ id: string }> }) {
  redirect(`/dashboard/payroll/runs/${(await params).id}`);
}
