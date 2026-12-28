import { load } from '../hr/_data';

export interface TimeEntry {
  id: string;
  data: {
    employee_name?: string;
    employeeName?: string;
    project_name?: string;
    date?: string;
    hours?: number;
    description?: string;
    billable?: boolean;
    status?: 'draft' | 'submitted' | 'approved';
  };
}

export const loadTimeEntries = () => load<TimeEntry[]>('/time/entries');
