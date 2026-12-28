/** Workflow definitions: one shape for the editor, AI suggestions, templates and setup by chat. */
import { z } from 'zod';

export const ENTITY_TYPES = [
  'CRMContact', 'CRMDeal', 'Ticket', 'Invoice', 'Expense', 'Employee', 'LeaveRequest', 'Contract', 'Vendor', 'Product', 'Task',
] as const;
export const CRM_EVENTS = [
  'lead_created', 'lead_qualified', 'lead_grade_changed', 'deal_won', 'deal_lost',
  'web_form_submitted', 'quote_accepted', 'quote_declined', 'meeting_booked',
  'call_missed', 'chat_lead', 'survey_answered', 'renewal_due', 'customer_at_risk',
] as const;
export const TRIGGER_TYPES = ['entity_created', 'entity_updated', 'event', 'schedule', 'webhook', 'manual'] as const;
export const ACTION_TYPES = [
  'send_email', 'send_notification', 'update_field', 'create_record', 'assign_record', 'call_webhook', 'ai_analysis', 'require_approval', 'wait',
] as const;

const ALIASES: Record<string, string> = {
  contact: 'CRMContact', lead: 'CRMContact', customer: 'CRMContact', deal: 'CRMDeal', opportunity: 'CRMDeal',
  serviceticket: 'Ticket', supportticket: 'Ticket',
};
export function entityName(raw: string): string {
  const key = raw.toLowerCase();
  return ALIASES[key] ?? ENTITY_TYPES.find((t) => t.toLowerCase() === key) ?? raw;
}

type Row = Record<string, unknown>;
const text = (max = 500) => z.preprocess((v) => (v == null ? undefined : String(v)), z.string().max(max).optional());
const pairs = z.preprocess(
  // Models and templates write { key: value }; the editor writes [{ key, value }].
  (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.entries(v).map(([key, value]) => ({ key, value: String(value ?? '') })) : v),
  z.array(z.object({ key: z.string(), value: z.string() })).max(50).optional(),
);

export const triggerSchema = z.object({
  type: z.enum(TRIGGER_TYPES),
  entityType: z.preprocess((v) => (typeof v === 'string' && v ? entityName(v) : undefined), z.string().max(64).optional()),
  event: z.enum(CRM_EVENTS).optional(),
  fieldName: text(100),
  newValue: text(),
  cron: text(100),
});
export const conditionSchema = z.object({
  id: text(40),
  field: z.string().max(100),
  operator: z.enum(['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'contains']),
  value: z.preprocess((v) => String(v ?? ''), z.string().max(500)),
});
export const actionSchema = z.object({
  id: text(40),
  type: z.enum(ACTION_TYPES),
  emailTemplate: text(60), emailTo: text(), emailSubject: text(), emailBody: text(20_000),
  message: text(4000),
  fieldName: text(100), fieldValue: text(4000),
  recordEntityType: z.preprocess((v) => (typeof v === 'string' && v ? entityName(v) : undefined), z.string().max(64).optional()),
  recordData: pairs,
  webhookUrl: text(2000), webhookMethod: z.enum(['GET', 'POST', 'PUT']).optional(), webhookHeaders: pairs,
  prompt: text(4000), outputField: text(100),
  waitMinutes: z.coerce.number().min(1).max(60 * 24 * 90).optional(),
});
export const workflowSchema = z.object({
  name: z.string().trim().min(1).max(128),
  description: text(1024),
  status: z.enum(['active', 'inactive', 'draft']).default('draft'),
  trigger: triggerSchema,
  conditions: z.array(conditionSchema).max(20).default([]),
  actions: z.array(actionSchema).min(1).max(30),
});
export type Workflow = z.infer<typeof workflowSchema>;
export type WorkflowAction = z.infer<typeof actionSchema>;
export type Condition = z.infer<typeof conditionSchema>;
export type Trigger = z.infer<typeof triggerSchema>;

/** Accepts the short names that models and older templates use. */
export function parseWorkflow(raw: unknown): Workflow {
  const w = (raw ?? {}) as Row;
  const t = (w['trigger'] ?? {}) as Row;
  const list = (v: unknown) => (Array.isArray(v) ? (v as Row[]) : []);
  return workflowSchema.parse({
    ...w,
    trigger: { ...t, fieldName: t['fieldName'] ?? t['field'], newValue: t['newValue'] ?? t['value'] },
    conditions: list(w['conditions']).map((c) => ({ ...c, operator: c['operator'] ?? c['op'] })),
    actions: list(w['actions']).map((a) => ({
      ...a,
      emailTemplate: a['emailTemplate'] ?? a['template'],
      emailTo: a['emailTo'] ?? a['to'],
      emailSubject: a['emailSubject'] ?? a['subject'],
      emailBody: a['emailBody'] ?? a['body'],
      fieldName: a['fieldName'] ?? a['field'],
      fieldValue: a['fieldValue'] ?? a['value'],
      recordEntityType: a['recordEntityType'] ?? a['entityType'],
      recordData: a['recordData'] ?? a['data'],
      webhookUrl: a['webhookUrl'] ?? a['url'],
      webhookMethod: a['webhookMethod'] ?? a['method'],
    })),
  });
}

/** What stops this workflow from being switched on, in words the user can act on. */
export function activationProblem(w: Workflow): string | null {
  const t = w.trigger;
  if ((t.type === 'entity_created' || t.type === 'entity_updated') && !t.entityType) return 'Choose which record type starts this workflow';
  if (t.type === 'event' && !t.event) return 'Choose which event starts this workflow';
  if (t.type === 'schedule' && !parseCron(t.cron ?? '')) return 'The schedule is not a valid cron expression, for example 0 9 * * 1-5';
  if (w.conditions.some((c) => !c.field.trim())) return 'Every condition needs a field';
  for (const [i, a] of w.actions.entries()) {
    const n = `Action ${i + 1}`;
    if (a.type === 'send_email' && !(a.emailTemplate && EMAIL_TEMPLATES[a.emailTemplate]) && !a.emailBody) return `${n} needs an email template or text`;
    if (a.type === 'send_notification' && !a.message) return `${n} needs a message`;
    if (a.type === 'update_field' && !a.fieldName) return `${n} needs a field to update`;
    if (a.type === 'create_record' && !a.recordEntityType) return `${n} needs a record type`;
    if (a.type === 'call_webhook' && !/^https?:\/\//.test(a.webhookUrl ?? '')) return `${n} needs a web address`;
    if (a.type === 'ai_analysis' && !a.prompt) return `${n} needs a prompt`;
    if (a.type === 'wait' && !a.waitMinutes) return `${n} needs a waiting time`;
  }
  return null;
}

/** Permissions the author must hold, so a workflow cannot do what its author may not. */
export function permissionsNeeded(w: Workflow): string[] {
  const types = new Set<string>();
  for (const a of w.actions) {
    if (a.type === 'create_record' && a.recordEntityType) types.add(a.recordEntityType);
    if (a.type === 'assign_record') types.add('CRMContact');
    if (a.type === 'update_field') types.add(w.trigger.entityType ?? 'CRMDeal');
    // Email text and web calls can carry a record's contents outside the company.
    if (a.type === 'call_webhook') types.add('*settings');
  }
  const need: Record<string, string> = {
    CRMContact: 'crm:write', CRMDeal: 'crm:write', Ticket: 'support:write', Invoice: 'invoices:write', Expense: 'invoices:write',
    Contract: 'invoices:write', Vendor: 'orders:write', Employee: 'hr:write', LeaveRequest: 'hr:write', Product: 'inventory:write', '*settings': 'settings:write',
  };
  // Reading counts too: a message can carry what the record says.
  const reads: Record<string, string> = { Invoice: 'invoices:read', Expense: 'invoices:read', Contract: 'invoices:read', Employee: 'hr:read', LeaveRequest: 'hr:read' };
  return [...new Set([...[...types].map((t) => need[t]), reads[w.trigger.entityType ?? '']].filter((p): p is string => Boolean(p)))];
}

// ── Evaluating ────────────────────────────────────────────────

export function conditionHolds(c: Pick<Condition, 'field' | 'operator' | 'value'>, record: Row): boolean {
  const raw = record[c.field];
  const missing = raw === undefined || raw === null || raw === '';
  const have = missing ? '' : String(raw);
  if (c.operator === 'eq') return have.toLowerCase() === c.value.toLowerCase() || (!missing && isNumber(have) && isNumber(c.value) && Number(have) === Number(c.value));
  if (c.operator === 'ne') return !conditionHolds({ ...c, operator: 'eq' }, record);
  if (missing) return false;
  if (c.operator === 'contains') {
    return Array.isArray(raw) ? raw.some((v) => String(v).toLowerCase() === c.value.toLowerCase()) : have.toLowerCase().includes(c.value.toLowerCase());
  }
  // ISO dates sort correctly as text.
  const [a, b] = isNumber(have) && isNumber(c.value) ? [Number(have), Number(c.value)] : [have, c.value];
  return c.operator === 'gt' ? a > b : c.operator === 'gte' ? a >= b : c.operator === 'lt' ? a < b : a <= b;
}
const isNumber = (v: string) => v.trim() !== '' && Number.isFinite(Number(v));

export function triggerMatches(t: Trigger, event: { type: string; entityType: string; record: Row; changed: string[] }): boolean {
  if (t.type !== event.type || t.entityType?.toLowerCase() !== event.entityType.toLowerCase()) return false;
  if (event.type !== 'entity_updated' || !t.fieldName) return true;
  return event.changed.includes(t.fieldName)
    && (!t.newValue || conditionHolds({ field: t.fieldName, operator: 'eq', value: t.newValue }, event.record));
}

export function render(template: string, record: Row): string {
  return template.replace(/\{\{\s*(?:record\.)?([\w.]+)\s*\}\}/g, (_m, key: string) => {
    const v = record[key];
    return v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
}

const DAY = 86_400_000;
/** Values that schedules filter on but that no record stores. */
export function withComputed(entityType: string, record: Row, now = new Date()): Row {
  const time = (...keys: string[]) => {
    const v = keys.map((k) => record[k]).find(Boolean);
    const t = v ? new Date(v as string).getTime() : NaN;
    return Number.isNaN(t) ? null : t;
  };
  const out: Row = { ...record };
  const created = time('createdAt');
  if (created !== null) out['hoursOpen'] = Math.floor((now.getTime() - created) / 3_600_000);
  if (entityType === 'Invoice') {
    const due = time('due_date', 'dueDate');
    const open = ['sent', 'overdue', 'partial', 'partially_paid', 'viewed'].includes(String(record['status']));
    out['daysOverdue'] = due !== null && open ? Math.max(0, Math.floor((now.getTime() - due) / DAY)) : 0;
  }
  if (entityType === 'Contract') {
    const end = time('endDate');
    if (end !== null) out['daysUntilExpiry'] = Math.ceil((end - now.getTime()) / DAY);
  }
  return out;
}

// ── Schedules (five-field cron, UTC) ──────────────────────────

const RANGES: Array<[number, number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];

export function parseCron(expr: string): Array<Set<number>> | null {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const fields = parts.map((part, i) => {
    const [min, max] = RANGES[i]!;
    const values = new Set<number>();
    for (const item of part.split(',')) {
      const m = item.match(/^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/);
      if (!m || (m[1] === '*' && m[2])) return null;
      const step = m[3] ? Number(m[3]) : 1;
      const from = m[1] === '*' ? min : Number(m[1]);
      const to = m[1] === '*' ? max : m[2] ? Number(m[2]) : m[3] ? max : from;
      if (step < 1 || from < min || to > max || from > to) return null;
      for (let v = from; v <= to; v += step) values.add(i === 4 ? v % 7 : v);
    }
    return values;
  });
  return fields.some((f) => !f) ? null : (fields as Array<Set<number>>);
}

export function cronMatches(expr: string, at: Date): boolean {
  const f = parseCron(expr);
  if (!f) return false;
  const [, , dom, , dow] = expr.trim().split(/\s+/) as [string, string, string, string, string];
  const inDom = f[2]!.has(at.getUTCDate());
  const inDow = f[4]!.has(at.getUTCDay());
  // Standard cron: when both day fields are set, either one is enough.
  const day = dom !== '*' && dow !== '*' ? inDom || inDow : inDom && inDow;
  return f[0]!.has(at.getUTCMinutes()) && f[1]!.has(at.getUTCHours()) && f[3]!.has(at.getUTCMonth() + 1) && day;
}

/** The latest minute this schedule was due, looking back a little so a restart does not lose a run. */
export function dueMinute(expr: string, now: Date, after: Date, lookBackMinutes = 10): Date | null {
  const start = Math.floor(now.getTime() / 60_000) * 60_000;
  for (let i = 0; i <= lookBackMinutes; i++) {
    const at = new Date(start - i * 60_000);
    if (at <= after) return null;
    if (cronMatches(expr, at)) return at;
  }
  return null;
}

// ── Content ───────────────────────────────────────────────────

export const EMAIL_TEMPLATES: Record<string, { subject: string; body: string }> = {
  invoice_reminder: { subject: 'Reminder: invoice {{number}}', body: 'Hello,\n\nThis is a friendly reminder that invoice {{number}} was due on {{due_date}}. If you have already paid, please ignore this message.\n\nThank you.' },
  welcome_employee: { subject: 'Welcome to the team', body: 'Hello {{first_name}},\n\nWelcome to the team. We are glad to have you with us.' },
  contract_expiry: { subject: 'Your contract "{{title}}" is ending soon', body: 'Hello,\n\nThe contract "{{title}}" ends on {{endDate}}. Please get in touch if you would like to renew it.' },
  portal_invite: { subject: 'Your customer portal', body: 'Hello {{name}},\n\nYou can follow your invoices and requests in our customer portal. Reply to this email if you need a sign-in link.' },
};

export const WORKFLOW_TEMPLATES = [
  {
    id: 'tpl-invoice-overdue', name: 'Invoice overdue reminder', category: 'finance',
    description: 'Email the customer once when an invoice is 7 days overdue',
    trigger: { type: 'schedule', cron: '0 9 * * *', entityType: 'Invoice' },
    conditions: [{ field: 'daysOverdue', operator: 'eq', value: '7' }],
    actions: [{ type: 'send_email', emailTemplate: 'invoice_reminder' }],
  },
  {
    id: 'tpl-lead-assign', name: 'Assign new leads', category: 'sales',
    description: 'Give each new contact an owner using your assignment rules',
    trigger: { type: 'entity_created', entityType: 'CRMContact' },
    conditions: [],
    actions: [{ type: 'assign_record' }],
  },
  {
    id: 'tpl-ticket-escalation', name: 'Urgent ticket escalation', category: 'support',
    description: 'Alert the team when an urgent ticket is still open after 4 hours',
    trigger: { type: 'schedule', cron: '0 * * * *', entityType: 'Ticket' },
    conditions: [
      { field: 'priority', operator: 'eq', value: 'urgent' },
      { field: 'status', operator: 'eq', value: 'open' },
      { field: 'hoursOpen', operator: 'gte', value: '4' },
    ],
    actions: [
      { type: 'send_notification', message: 'Urgent ticket {{ticket_number}} has been open for {{hoursOpen}} hours: {{subject}}' },
      { type: 'update_field', fieldName: 'status', fieldValue: 'in_progress' },
    ],
  },
  {
    id: 'tpl-contract-expiry', name: 'Contract expiry alert', category: 'finance',
    description: 'Tell the team 30 days before a contract ends',
    trigger: { type: 'schedule', cron: '0 8 * * *', entityType: 'Contract' },
    conditions: [{ field: 'daysUntilExpiry', operator: 'eq', value: '30' }],
    actions: [{ type: 'send_notification', message: 'Contract "{{title}}" with {{partyB}} ends on {{endDate}}' }],
  },
  {
    id: 'tpl-onboarding', name: 'New employee onboarding', category: 'hr',
    description: 'Create the first onboarding task and send a welcome email',
    trigger: { type: 'entity_created', entityType: 'Employee' },
    conditions: [],
    actions: [
      { type: 'create_record', recordEntityType: 'Task', recordData: [{ key: 'title', value: 'Complete HR paperwork for {{first_name}} {{last_name}}' }] },
      { type: 'send_email', emailTemplate: 'welcome_employee' },
    ],
  },
  {
    id: 'tpl-deal-won', name: 'Celebrate won deals', category: 'sales',
    description: 'Notify the team when a deal is won',
    trigger: { type: 'event', event: 'deal_won' },
    conditions: [],
    actions: [{ type: 'send_notification', message: 'Deal won: {{title}} ({{value}} {{currency}})' }],
  },
  {
    id: 'tpl-hot-form', name: 'Web form follow-up', category: 'sales',
    description: 'Thank people who fill in a web form',
    trigger: { type: 'event', event: 'web_form_submitted' },
    conditions: [],
    actions: [{ type: 'send_email', emailTemplate: 'custom', emailSubject: 'Thanks for getting in touch', emailBody: 'Hello {{name}},\n\nThank you for your message. We will get back to you shortly.' }],
  },
];
