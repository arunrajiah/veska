/** Built-in roles every tenant starts with. Capabilities use the "module:action" vocabulary. */
export interface DefaultRole {
  name: string;
  description: string;
  capabilities: string[];
}

export const DEFAULT_ROLES: DefaultRole[] = [
  { name: 'Admin', description: 'Full access to all features', capabilities: ['*'] },
  {
    name: 'Manager',
    description: 'Broad operational access across modules',
    capabilities: [
      'crm:read', 'crm:write',
      'support:read', 'support:write',
      'inventory:read', 'inventory:write',
      'invoices:read', 'invoices:write',
      'expenses:read', 'expenses:write',
      'hr:read',
      'orders:read', 'orders:write',
      'projects:read', 'projects:write',
      'reports:read',
      'workflows:write',
    ],
  },
  {
    name: 'Finance',
    description: 'Access to financial modules',
    capabilities: [
      'invoices:read', 'invoices:write',
      'expenses:read', 'expenses:write',
      'budgets:read', 'budgets:write',
      'reports:read',
    ],
  },
  {
    name: 'HR',
    description: 'Access to HR and payroll modules',
    capabilities: ['hr:read', 'hr:write', 'payroll:read', 'payroll:write', 'reports:read'],
  },
  {
    name: 'Sales',
    description: 'Access to sales and CRM modules',
    capabilities: ['orders:read', 'orders:write', 'crm:read', 'crm:write'],
  },
  {
    name: 'Support',
    description: 'Access to the support desk and customer records',
    capabilities: ['support:read', 'support:write', 'crm:read', 'crm:write'],
  },
  {
    name: 'Viewer',
    description: 'Read-only access across core modules',
    capabilities: ['invoices:read', 'expenses:read', 'hr:read', 'orders:read', 'projects:read', 'reports:read'],
  },
];
