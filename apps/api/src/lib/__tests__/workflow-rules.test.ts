import { describe, expect, it } from 'vitest';
import {
  WORKFLOW_TEMPLATES, activationProblem, conditionHolds, cronMatches, dueMinute, parseCron, parseWorkflow, permissionsNeeded, render, triggerMatches, withComputed,
} from '../workflow-rules.js';

const at = (iso: string) => new Date(iso);

describe('schedules', () => {
  it('matches cron fields in UTC', () => {
    expect(cronMatches('0 9 * * 1-5', at('2026-12-28T09:00:30Z'))).toBe(true); // Monday
    expect(cronMatches('0 9 * * 1-5', at('2026-12-27T09:00:00Z'))).toBe(false); // Sunday
    expect(cronMatches('*/15 * * * *', at('2026-12-28T10:45:00Z'))).toBe(true);
    expect(cronMatches('0 0 * * 7', at('2026-12-27T00:00:00Z'))).toBe(true);
  });
  it('treats two day fields as either one, like cron does', () => {
    expect(cronMatches('0 0 1 * 1', at('2026-12-28T00:00:00Z'))).toBe(true);
    expect(cronMatches('0 0 28 * 5', at('2026-12-28T00:00:00Z'))).toBe(true);
    expect(cronMatches('0 0 1 * 5', at('2026-12-28T00:00:00Z'))).toBe(false);
  });
  it('rejects invalid expressions', () => {
    for (const bad of ['', '* * * *', '61 * * * *', '5-1 * * * *', '*/0 * * * *', 'x * * * *']) expect(parseCron(bad)).toBeNull();
  });
  it('catches up after a short outage but never runs a time twice', () => {
    const now = at('2026-12-28T09:04:00Z');
    expect(dueMinute('0 9 * * *', now, new Date(0))?.toISOString()).toBe('2026-12-28T09:00:00.000Z');
    expect(dueMinute('0 9 * * *', now, at('2026-12-28T09:00:00Z'))).toBeNull();
    expect(dueMinute('0 9 * * *', at('2026-12-28T09:30:00Z'), new Date(0))).toBeNull();
  });
});

describe('conditions and triggers', () => {
  it('compares numbers as numbers and dates as dates', () => {
    expect(conditionHolds({ field: 'v', operator: 'gt', value: '9' }, { v: '10' })).toBe(true);
    expect(conditionHolds({ field: 'd', operator: 'lt', value: '2026-12-01' }, { d: '2026-11-30' })).toBe(true);
    expect(conditionHolds({ field: 'v', operator: 'eq', value: '100' }, { v: '100.00' })).toBe(true);
  });
  it('does not let a missing value pass a comparison', () => {
    expect(conditionHolds({ field: 'x', operator: 'lt', value: '5' }, {})).toBe(false);
    expect(conditionHolds({ field: 'x', operator: 'ne', value: '5' }, {})).toBe(true);
  });
  it('fires on the chosen field and value only', () => {
    const t = { type: 'entity_updated' as const, entityType: 'CRMDeal', fieldName: 'status', newValue: 'won' };
    const event = { type: 'entity_updated', entityType: 'crmdeal', record: { status: 'won' }, changed: ['status'] };
    expect(triggerMatches(t, event)).toBe(true);
    expect(triggerMatches(t, { ...event, changed: ['title'] })).toBe(false);
    expect(triggerMatches(t, { ...event, record: { status: 'lost' } })).toBe(false);
  });
  it('counts overdue days for unpaid invoices only', () => {
    const now = at('2026-12-28T12:00:00Z');
    expect(withComputed('Invoice', { status: 'sent', due_date: '2026-12-21' }, now)['daysOverdue']).toBe(7);
    expect(withComputed('Invoice', { status: 'paid', due_date: '2026-12-21' }, now)['daysOverdue']).toBe(0);
  });
  it('leaves unknown placeholders empty', () => {
    expect(render('Hi {{ name }}{{nope}}', { name: 'Vera' })).toBe('Hi Vera');
  });
});

describe('definitions', () => {
  it('accepts every built-in template, ready to switch on', () => {
    for (const t of WORKFLOW_TEMPLATES) expect(activationProblem(parseWorkflow({ ...t, status: 'active' })), t.name).toBeNull();
  });
  it('understands the short names models use', () => {
    const w = parseWorkflow({
      name: 'x', trigger: { type: 'entity_updated', entityType: 'deal', field: 'status', value: 'won' },
      conditions: [{ field: 'value', op: 'gt', value: 10 }], actions: [{ type: 'create_record', entityType: 'Task', data: { title: 'Call' } }],
    });
    expect(w.trigger).toMatchObject({ entityType: 'CRMDeal', fieldName: 'status', newValue: 'won' });
    expect(w.conditions[0]).toMatchObject({ operator: 'gt', value: '10' });
    expect(w.actions[0]).toMatchObject({ recordEntityType: 'Task', recordData: [{ key: 'title', value: 'Call' }] });
    expect(w.status).toBe('draft');
  });
  it('asks the author for the permissions the workflow would use', () => {
    const w = (o: object) => permissionsNeeded(parseWorkflow({ name: 'x', trigger: { type: 'manual' }, ...o }));
    expect(w({ trigger: { type: 'entity_created', entityType: 'Employee' }, actions: [{ type: 'send_notification', message: 'x' }] })).toEqual(['hr:read']);
    expect(w({ actions: [{ type: 'call_webhook', url: 'https://x.test' }] })).toEqual(['settings:write']);
    expect(w({ trigger: { type: 'entity_created', entityType: 'Contract' }, actions: [{ type: 'update_field', field: 'status', value: 'a' }] })).toContain('invoices:write');
  });
});
