/**
 * What the Veska agent can do. Every tool is a call to our own HTTP API, made as the person
 * the agent is talking to, so permissions, validation, approvals and audit are exactly the
 * ones that apply when they click the same thing in the dashboard.
 */

export type Input = Record<string, unknown>;

export interface ApiCall {
  method: 'GET' | 'POST' | 'PATCH';
  path: string;
  query?: Record<string, unknown>;
  body?: Input;
}

export interface AgentTool {
  name: string;
  description: string;
  properties: Record<string, unknown>;
  required?: string[];
  /** A representative call, used to decide whether to offer the tool at all. */
  route: [ApiCall['method'], string];
  call: (input: Input) => ApiCall;
  /**
   * Set for anything that reaches a customer, moves money or is hard to undo. Returns the
   * sentence the user must agree to, built from the real input rather than the model's words.
   */
  confirm?: (input: Input) => string | null;
}

const text = { type: 'string' };
const number = { type: 'number' };
const limit = { type: 'number', description: 'How many to return, 10 by default' };
const date = { type: 'string', description: 'YYYY-MM-DD' };
const id = (v: unknown) => encodeURIComponent(String(v));
const pick = (input: Input, ...keys: string[]) =>
  Object.fromEntries(keys.filter((k) => input[k] !== undefined && input[k] !== null).map((k) => [k, input[k]]));
const money = (amount: unknown, currency: unknown) => `${String(currency ?? 'USD')} ${Number(amount).toFixed(2)}`;
const today = () => new Date().toISOString().slice(0, 10);

const contactProps = {
  name: text, email: text, phone: text, company: text, title: { ...text, description: 'Job title' }, notes: text,
};
const contactKeys = Object.keys(contactProps);

export const AGENT_TOOLS: AgentTool[] = [
  // ── Look things up ──────────────────────────────────────────
  {
    name: 'search_everything',
    description: 'Full-text search across all records. Use when you do not know what kind of record something is.',
    properties: { q: text, limit },
    required: ['q'],
    route: ['GET', '/search'],
    call: (i) => ({ method: 'GET', path: '/search', query: { q: i['q'], limit: i['limit'] ?? 10 } }),
  },
  {
    name: 'find_contacts',
    description: 'Find contacts (existing customers and people we know) by name, email or company.',
    properties: { q: text, limit },
    route: ['GET', '/crm/contacts'],
    call: (i) => ({ method: 'GET', path: '/crm/contacts', query: { q: i['q'], limit: i['limit'] ?? 10 } }),
  },
  {
    name: 'find_leads',
    description: 'Find leads (people not yet qualified) by name, email or company.',
    properties: { q: text, status: text, limit },
    route: ['GET', '/crm/leads'],
    call: (i) => ({ method: 'GET', path: '/crm/leads', query: { ...pick(i, 'q', 'status'), limit: i['limit'] ?? 10 } }),
  },
  {
    name: 'find_companies',
    description: 'Find companies by name.',
    properties: { q: text, limit },
    route: ['GET', '/crm/companies'],
    call: (i) => ({ method: 'GET', path: '/crm/companies', query: { q: i['q'], limit: i['limit'] ?? 10 } }),
  },
  {
    name: 'find_deals',
    description: 'Find deals by title, contact or company name, optionally by status or stage.',
    properties: { q: text, status: { type: 'string', enum: ['open', 'won', 'lost'] }, stage: text, contactId: text, limit },
    route: ['GET', '/crm/deals'],
    call: (i) => ({ method: 'GET', path: '/crm/deals', query: { ...pick(i, 'q', 'status', 'stage', 'contactId'), limit: i['limit'] ?? 10 } }),
  },
  {
    name: 'get_timeline',
    description: 'Recent notes, emails, calls, meetings and messages for a contact or a deal.',
    properties: { contactId: text, dealId: text },
    route: ['GET', '/crm-intel/activities'],
    call: (i) => ({ method: 'GET', path: '/crm-intel/activities', query: pick(i, 'contactId', 'dealId') }),
  },
  {
    name: 'list_follow_up_tasks',
    description: 'Open CRM tasks that are overdue or due soon.',
    properties: { days: { type: 'number', description: 'Look ahead this many days, 7 by default' }, ownerId: text },
    route: ['GET', '/crm-intel/tasks'],
    call: (i) => ({ method: 'GET', path: '/crm-intel/tasks', query: pick(i, 'days', 'ownerId') }),
  },
  {
    name: 'pipeline_digest',
    description: 'The state of the sales pipeline today: what needs attention, wins, forecast.',
    properties: {},
    route: ['GET', '/crm-ai/digest'],
    call: () => ({ method: 'GET', path: '/crm-ai/digest' }),
  },
  {
    name: 'sales_forecast',
    description: 'Expected revenue from open deals.',
    properties: { ownerId: text },
    route: ['GET', '/crm-intel/forecast'],
    call: (i) => ({ method: 'GET', path: '/crm-intel/forecast', query: pick(i, 'ownerId') }),
  },
  {
    name: 'deals_at_risk',
    description: 'Health of every open deal, worst first, with the reasons.',
    properties: { ownerId: text },
    route: ['GET', '/crm-intel/deals/health'],
    call: (i) => ({ method: 'GET', path: '/crm-intel/deals/health', query: pick(i, 'ownerId') }),
  },
  {
    name: 'list_calls',
    description: 'Phone calls, newest first, with outcome and summary. Optionally for one contact, or only missed ones.',
    properties: { contactId: text, missed: { type: 'boolean' }, limit },
    route: ['GET', '/crm-calls'],
    call: (i) => ({ method: 'GET', path: '/crm-calls', query: { ...pick(i, 'contactId'), ...(i['missed'] === true ? { missed: 'true' } : {}), limit: i['limit'] ?? 10 } }),
  },
  {
    name: 'list_website_chats',
    description: 'Conversations from the website chat. Status waiting means that a visitor waits for a person.',
    properties: { status: { type: 'string', enum: ['ai', 'waiting', 'human', 'closed'] }, limit },
    route: ['GET', '/crm-chat/sessions'],
    call: (i) => ({ method: 'GET', path: '/crm-chat/sessions', query: { ...pick(i, 'status'), limit: i['limit'] ?? 10 } }),
  },
  {
    name: 'list_campaigns',
    description: 'Email campaigns with status, recipients, opens, clicks and opt-outs.',
    properties: {},
    route: ['GET', '/crm-campaigns'],
    call: () => ({ method: 'GET', path: '/crm-campaigns' }),
  },
  {
    name: 'list_segments',
    description: 'Audience segments with their rules and how many contacts can get an email.',
    properties: {},
    route: ['GET', '/crm-campaigns/segments'],
    call: () => ({ method: 'GET', path: '/crm-campaigns/segments' }),
  },
  {
    name: 'get_survey_results',
    description: 'Customer surveys with the Net Promoter Score or satisfaction and the number of answers.',
    properties: {},
    route: ['GET', '/crm-surveys'],
    call: () => ({ method: 'GET', path: '/crm-surveys' }),
  },
  {
    name: 'get_recurring_revenue',
    description: 'Monthly and yearly recurring revenue, customers lost, retention and the change by month.',
    properties: {},
    route: ['GET', '/crm-subscriptions/overview'],
    call: () => ({ method: 'GET', path: '/crm-subscriptions/overview' }),
  },
  {
    name: 'list_subscriptions',
    description: 'Customer subscriptions with price, renewal date and status. Status: active, paused, upcoming or canceled.',
    properties: { status: text, search: text },
    route: ['GET', '/crm-subscriptions'],
    call: (i) => ({ method: 'GET', path: `/crm-subscriptions?${new URLSearchParams({ ...(i['status'] ? { status: String(i['status']) } : {}), ...(i['search'] ? { q: String(i['search']) } : {}) })}` }),
  },
  {
    name: 'get_customer_health',
    description: 'Paying customers by how likely they are to stay, lowest first, with the reasons.',
    properties: {},
    route: ['GET', '/crm-subscriptions/customers'],
    call: () => ({ method: 'GET', path: '/crm-subscriptions/customers' }),
  },
  {
    name: 'create_campaign_draft',
    description: 'Save an email campaign as a draft for a segment. Nothing is sent: a person checks and sends it. Placeholders: {{first_name | there}}, {{company | your company}}.',
    properties: { name: text, subject: text, body: text, segmentId: text },
    required: ['name', 'subject', 'body', 'segmentId'],
    route: ['POST', '/crm-campaigns'],
    call: (i) => ({ method: 'POST', path: '/crm-campaigns', body: { ...pick(i, 'name', 'subject', 'body', 'segmentId'), audience: 'segment' } }),
  },
  {
    name: 'list_quotes',
    description: 'Quotes, optionally for one deal or in one status (draft, sent, accepted, declined).',
    properties: { dealId: text, status: text },
    route: ['GET', '/crm-quotes'],
    call: (i) => ({ method: 'GET', path: '/crm-quotes', query: pick(i, 'dealId', 'status') }),
  },
  {
    name: 'list_sequences',
    description: 'Sales sequences (automated follow-ups) and whether they are active.',
    properties: {},
    route: ['GET', '/crm-sequences'],
    call: () => ({ method: 'GET', path: '/crm-sequences' }),
  },
  {
    name: 'list_invoices',
    description: 'Invoices, optionally by status (draft, sent, paid, overdue).',
    properties: { status: text, limit },
    route: ['GET', '/finance/invoices'],
    call: (i) => ({ method: 'GET', path: '/finance/invoices', query: { ...pick(i, 'status'), limit: i['limit'] ?? 10 } }),
  },
  {
    name: 'list_expenses',
    description: 'Expense claims, optionally by status (draft, submitted, approved, rejected, paid).',
    properties: { status: text },
    route: ['GET', '/expenses'],
    call: (i) => ({ method: 'GET', path: '/expenses', query: pick(i, 'status') }),
  },
  {
    name: 'profit_and_loss',
    description: 'Income, expenses and net profit from the books for a period. Leave dates out for this year so far.',
    properties: { from: { ...text, description: 'YYYY-MM-DD' }, to: { ...text, description: 'YYYY-MM-DD' }, currency: { ...text, description: 'For example USD' } },
    route: ['GET', '/finance/statements/profit-loss'],
    call: (i) => ({ method: 'GET', path: '/finance/statements/profit-loss', query: pick(i, 'from', 'to', 'currency') }),
  },
  {
    name: 'who_owes_us',
    description: 'Unpaid customer invoices with how many days late each one is, and totals by age.',
    properties: {},
    route: ['GET', '/finance/statements/receivables'],
    call: () => ({ method: 'GET', path: '/finance/statements/receivables' }),
  },
  {
    name: 'bank_status',
    description: 'Bank accounts with their balance, how many statement lines still need review, and why the bank and the books differ.',
    properties: {},
    route: ['GET', '/finance/bank'],
    call: () => ({ method: 'GET', path: '/finance/bank' }),
  },
  {
    name: 'list_bank_lines',
    description: 'Bank statement lines of one account from bank_status, with what each one most likely is.',
    properties: { bankAccountId: text, status: { type: 'string', enum: ['new', 'settled', 'ignored'] }, q: { ...text, description: 'Words in the description' }, limit },
    required: ['bankAccountId'],
    route: ['GET', '/finance/bank/x/lines'],
    call: (i) => ({ method: 'GET', path: `/finance/bank/${id(i['bankAccountId'])}/lines`, query: { ...pick(i, 'status', 'q'), limit: i['limit'] ?? 10 } }),
  },
  {
    name: 'list_tickets',
    description: 'Customer support tickets.',
    properties: {
      q: { ...text, description: 'Words in the subject' },
      status: { type: 'string', enum: ['open', 'in_progress', 'waiting_customer', 'resolved', 'closed'] },
      priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] },
    },
    route: ['GET', '/support/tickets'],
    call: (i) => ({ method: 'GET', path: '/support/tickets', query: pick(i, 'q', 'status', 'priority') }),
  },
  {
    name: 'get_ticket',
    description: 'One support ticket with its messages.',
    properties: { ticketId: text },
    required: ['ticketId'],
    route: ['GET', '/support/tickets/x'],
    call: (i) => ({ method: 'GET', path: `/support/tickets/${id(i['ticketId'])}` }),
  },
  {
    name: 'list_pending_approvals',
    description: 'Things waiting for an approval decision.',
    properties: {},
    route: ['GET', '/approval-requests/triggers'],
    call: () => ({ method: 'GET', path: '/approval-requests/triggers' }),
  },
  {
    name: 'stock_levels',
    description: 'Current stock per product and warehouse.',
    properties: {},
    route: ['GET', '/inventory/stock'],
    call: () => ({ method: 'GET', path: '/inventory/stock' }),
  },
  {
    name: 'list_team',
    description: 'People in this company. identityId is the value to use as an owner.',
    properties: {},
    route: ['GET', '/users'],
    call: () => ({ method: 'GET', path: '/users' }),
  },

  // ── Internal changes: done straight away ────────────────────
  {
    name: 'create_lead',
    description: 'Add a new lead.',
    properties: { ...contactProps, source: text },
    required: ['name'],
    route: ['POST', '/crm/leads'],
    call: (i) => ({ method: 'POST', path: '/crm/leads', body: pick(i, ...contactKeys, 'source') }),
  },
  {
    name: 'create_contact',
    description: 'Add a new contact.',
    properties: contactProps,
    required: ['name'],
    route: ['POST', '/crm/contacts'],
    call: (i) => ({ method: 'POST', path: '/crm/contacts', body: pick(i, ...contactKeys) }),
  },
  {
    name: 'update_contact',
    description: 'Change details of a contact or lead.',
    properties: { contactId: text, ...contactProps, ownerId: text },
    required: ['contactId'],
    route: ['PATCH', '/crm/contacts/x'],
    call: (i) => ({ method: 'PATCH', path: `/crm/contacts/${id(i['contactId'])}`, body: pick(i, ...contactKeys, 'ownerId') }),
  },
  {
    name: 'create_deal',
    description: 'Open a new deal.',
    properties: { name: text, value: number, currency: text, contactId: text, companyId: text, closeDate: date, stage: text, notes: text, ownerId: text },
    required: ['name'],
    route: ['POST', '/crm/deals'],
    call: (i) => ({ method: 'POST', path: '/crm/deals', body: pick(i, 'name', 'value', 'currency', 'contactId', 'companyId', 'closeDate', 'stage', 'notes', 'ownerId') }),
  },
  {
    name: 'update_deal',
    description: 'Change a deal, or move it to another stage. Use stage closed_won or closed_lost to close it; closed_lost needs lostReason.',
    properties: { dealId: text, name: text, value: number, closeDate: date, stage: text, probability: number, notes: text, ownerId: text, lostReason: text },
    required: ['dealId'],
    route: ['PATCH', '/crm/deals/x'],
    call: (i) => ({ method: 'PATCH', path: `/crm/deals/${id(i['dealId'])}`, body: pick(i, 'name', 'value', 'closeDate', 'stage', 'probability', 'notes', 'ownerId', 'lostReason') }),
    // Closing a deal creates a sales order and starts automations.
    confirm: (i) =>
      i['stage'] === 'closed_won' ? `Mark deal ${String(i['dealId'])} as won (this creates a sales order)`
        : i['stage'] === 'closed_lost' ? `Mark deal ${String(i['dealId'])} as lost: ${String(i['lostReason'] ?? 'no reason given')}`
          : null,
  },
  {
    name: 'log_activity',
    description: 'Record a note, call, meeting or email on a contact or deal.',
    properties: { type: { type: 'string', enum: ['note', 'call', 'meeting', 'email'] }, subject: text, body: text, contactId: text, dealId: text },
    required: ['type', 'body'],
    route: ['POST', '/crm-intel/activities'],
    call: (i) => ({ method: 'POST', path: '/crm-intel/activities', body: { ...pick(i, 'type', 'subject', 'body', 'contactId', 'dealId'), completedAt: new Date().toISOString() } }),
  },
  {
    name: 'create_follow_up_task',
    description: 'Create a task on a contact or deal, for later.',
    properties: { subject: text, dueAt: { type: 'string', description: 'ISO date or date-time' }, contactId: text, dealId: text, ownerId: text },
    required: ['subject'],
    route: ['POST', '/crm-intel/activities'],
    call: (i) => ({ method: 'POST', path: '/crm-intel/activities', body: { type: 'task', ...pick(i, 'subject', 'dueAt', 'contactId', 'dealId', 'ownerId') } }),
  },
  {
    name: 'create_quote_draft',
    description: 'Create a draft quote for a deal or contact. Nothing is sent to the customer.',
    properties: {
      title: text, dealId: text, contactId: text, currency: text, discountPct: number, validUntil: date, notes: text,
      items: {
        type: 'array',
        items: { type: 'object', properties: { description: text, quantity: number, unitPrice: number, taxRate: number }, required: ['description', 'quantity', 'unitPrice'] },
      },
    },
    required: ['items'],
    route: ['POST', '/crm-quotes'],
    call: (i) => ({ method: 'POST', path: '/crm-quotes', body: pick(i, 'title', 'dealId', 'contactId', 'currency', 'discountPct', 'validUntil', 'notes', 'items') }),
  },
  {
    name: 'create_ticket',
    description: 'Open a support ticket.',
    properties: { subject: text, priority: { type: 'string', enum: ['low', 'medium', 'high', 'urgent'] } },
    required: ['subject'],
    route: ['POST', '/support/tickets'],
    call: (i) => ({ method: 'POST', path: '/support/tickets', body: pick(i, 'subject', 'priority') }),
  },
  {
    name: 'set_ticket_status',
    description: 'Move a support ticket to another status.',
    properties: { ticketId: text, status: { type: 'string', enum: ['open', 'in_progress', 'waiting_customer', 'resolved', 'closed'] }, note: text },
    required: ['ticketId', 'status'],
    route: ['PATCH', '/support/tickets/x/status'],
    call: (i) => ({ method: 'PATCH', path: `/support/tickets/${id(i['ticketId'])}/status`, body: pick(i, 'status', 'note') }),
  },
  {
    name: 'create_expense_draft',
    description: 'Create a draft expense claim for the person you are talking to.',
    properties: { description: text, amount: number, currency: text, date, category: { type: 'string', enum: ['travel', 'meals', 'equipment', 'software', 'office', 'other'] } },
    required: ['description', 'amount'],
    route: ['POST', '/expenses'],
    call: (i) => ({ method: 'POST', path: '/expenses', body: { ...pick(i, 'description', 'amount', 'currency', 'category'), date: i['date'] ?? today(), status: 'draft' } }),
  },

  // ── Reaches a customer or moves money: always confirmed ─────
  {
    name: 'send_email_to_contact',
    description: 'Email a contact from the user\'s own mailbox. Write the full message yourself in body.',
    properties: { contactId: text, dealId: text, subject: text, body: text },
    required: ['contactId', 'subject', 'body'],
    route: ['POST', '/crm-mailbox/send'],
    call: (i) => ({ method: 'POST', path: '/crm-mailbox/send', body: pick(i, 'contactId', 'dealId', 'subject', 'body') }),
    confirm: (i) => `Email contact ${String(i['contactId'])}\nSubject: ${String(i['subject'])}\n\n${String(i['body'])}`,
  },
  {
    name: 'send_quote',
    description: 'Email a quote to its customer.',
    properties: { quoteId: text },
    required: ['quoteId'],
    route: ['POST', '/crm-quotes/x/send'],
    call: (i) => ({ method: 'POST', path: `/crm-quotes/${id(i['quoteId'])}/send`, body: {} }),
    confirm: (i) => `Email quote ${String(i['quoteId'])} to the customer`,
  },
  {
    name: 'enroll_in_sequence',
    description: 'Start automated follow-ups for one or more contacts.',
    properties: { sequenceId: text, contactIds: { type: 'array', items: text }, dealId: text },
    required: ['sequenceId', 'contactIds'],
    route: ['POST', '/crm-sequences/x/enroll'],
    call: (i) => ({ method: 'POST', path: `/crm-sequences/${id(i['sequenceId'])}/enroll`, body: pick(i, 'contactIds', 'dealId') }),
    confirm: (i) => `Start sequence ${String(i['sequenceId'])} for ${Array.isArray(i['contactIds']) ? i['contactIds'].length : 1} contact(s). They will receive automated messages`,
  },
  {
    name: 'reply_to_ticket',
    description: 'Send a reply to the customer on a support ticket.',
    properties: { ticketId: text, message: text },
    required: ['ticketId', 'message'],
    route: ['POST', '/support/tickets/x/reply'],
    call: (i) => ({ method: 'POST', path: `/support/tickets/${id(i['ticketId'])}/reply`, body: pick(i, 'message') }),
    confirm: (i) => `Reply to the customer on ticket ${String(i['ticketId'])}:\n\n${String(i['message'])}`,
  },
  {
    name: 'create_invoice',
    description: 'Create a draft invoice. customer is the customer name or contact id.',
    properties: {
      customer: text, currency: text, dueDate: date, notes: text,
      items: { type: 'array', items: { type: 'object', properties: { description: text, quantity: number, unitPrice: number }, required: ['description', 'quantity', 'unitPrice'] } },
    },
    required: ['customer', 'items'],
    route: ['POST', '/finance/invoices'],
    call: (i) => ({
      method: 'POST',
      path: '/finance/invoices',
      body: {
        customer_id: String(i['customer']),
        issue_date: today(),
        due_date: i['dueDate'] ?? new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
        ...pick(i, 'currency', 'notes'),
        line_items: (Array.isArray(i['items']) ? (i['items'] as Input[]) : []).map((l) => ({
          description: String(l['description'] ?? ''), quantity: Number(l['quantity']), unit_price: Number(l['unitPrice']),
        })),
      },
    }),
    confirm: (i) => {
      const items = Array.isArray(i['items']) ? (i['items'] as Input[]) : [];
      const total = items.reduce((sum, l) => sum + Number(l['quantity']) * Number(l['unitPrice']), 0);
      return `Create an invoice for ${String(i['customer'])}, total ${money(total, i['currency'])}:\n${items.map((l) => `- ${String(l['description'])}: ${String(l['quantity'])} x ${money(l['unitPrice'], i['currency'])}`).join('\n')}`;
    },
  },
  {
    name: 'send_invoice',
    description: 'Send an invoice to its customer.',
    properties: { invoiceId: text },
    required: ['invoiceId'],
    route: ['PATCH', '/finance/invoices/x/send'],
    call: (i) => ({ method: 'PATCH', path: `/finance/invoices/${id(i['invoiceId'])}/send`, body: {} }),
    confirm: (i) => `Send invoice ${String(i['invoiceId'])} to the customer`,
  },
  {
    name: 'call_contact',
    description: "Start a phone call: rings the user's own phone, then connects the contact.",
    properties: { contactId: text, dealId: text },
    required: ['contactId'],
    route: ['POST', '/crm-calls'],
    call: (i) => ({ method: 'POST', path: '/crm-calls', body: pick(i, 'contactId', 'dealId') }),
    confirm: () => 'Ring your phone now and connect this contact',
  },
  {
    name: 'accept_bank_matches',
    description: 'Accept every clear match on a bank account from bank_status: marks the matching invoices, bills and expenses as paid.',
    properties: { bankAccountId: text },
    required: ['bankAccountId'],
    route: ['POST', '/finance/bank/x/accept'],
    call: (i) => ({ method: 'POST', path: `/finance/bank/${id(i['bankAccountId'])}/accept`, body: {} }),
    confirm: () => 'Accept all clear bank matches and mark those invoices, bills and expenses as paid',
  },
  {
    name: 'decide_approval',
    description: 'Approve or reject something from list_pending_approvals.',
    properties: { approvalId: text, decision: { type: 'string', enum: ['approved', 'rejected'] }, reason: text },
    required: ['approvalId', 'decision'],
    route: ['PATCH', '/approval-requests/triggers/x/decide'],
    call: (i) => ({ method: 'PATCH', path: `/approval-requests/triggers/${id(i['approvalId'])}/decide`, body: pick(i, 'decision', 'reason') }),
    confirm: (i) => `${i['decision'] === 'approved' ? 'Approve' : 'Reject'} request ${String(i['approvalId'])}${i['reason'] ? ` (${String(i['reason'])})` : ''}`,
  },
];

export const toolByName = new Map(AGENT_TOOLS.map((t) => [t.name, t]));
