import { companyCurrency } from '../../../hr/_data';
import RunForm from './run-form.js';

export default async function NewPayrollRunPage() {
  return <RunForm currency={await companyCurrency()} />;
}
