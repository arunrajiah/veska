import { describe, expect, it, vi } from 'vitest';

vi.mock('../../shared.js', () => ({ sharedDb: {}, sharedLlm: {}, sharedQueueService: {}, sharedAuditService: {} }));

import { isDeadAddress, readReport } from '../bounces.js';
import { healthOf, type Signals } from '../customer-health.js';
import { addMonths, mrrOf, nextPeriod, nextRenewal, revenueByMonth } from '../subscriptions.js';

describe('periods', () => {
  it('keeps the day of the month', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-01-31', 2)).toBe('2026-03-31');
    expect(nextPeriod('2026-01-31', 'monthly', '2026-02-10')).toBe('2026-02-28');
    expect(nextPeriod('2026-01-05', 'weekly', '2026-01-13')).toBe('2026-01-19');
    expect(nextPeriod('2026-01-05', 'weekly', '2026-01-12')).toBe('2026-01-12');
    expect(nextRenewal('2024-02-29', 12, '2026-03-01')).toBe('2027-02-28');
    expect(nextRenewal('2025-06-01', 12, '2026-06-01')).toBe('2027-06-01');
  });
  it('turns every period into a month', () => {
    expect(mrrOf({ quantity: '2', unitPrice: '600.00', interval: 'annually' })).toBe(100);
    expect(mrrOf({ quantity: 1, unitPrice: 90, interval: 'quarterly' })).toBe(30);
    expect(mrrOf({ quantity: 1, unitPrice: 12, interval: 'weekly' })).toBeCloseTo(52);
  });
});

describe('recurring revenue', () => {
  it('counts per customer, not per subscription', () => {
    const { months } = revenueByMonth([
      { customer: 'a', subscription: '1', day: '2026-01-10', mrr: 100 }, { customer: 'b', subscription: '2', day: '2026-01-11', mrr: 50 },
      { customer: 'a', subscription: '3', day: '2026-02-01', mrr: 40 }, { customer: 'a', subscription: '1', day: '2026-03-01', mrr: 0 },
      { customer: 'b', subscription: '2', day: '2026-03-31', mrr: 0 }, { customer: 'b', subscription: '2', day: '2026-04-02', mrr: 60 },
    ], '2026-04-15', 4);
    expect(months).toEqual([
      { month: '2026-01', mrr: 150, new: 150, expansion: 0, contraction: 0, churn: 0 }, { month: '2026-02', mrr: 190, new: 0, expansion: 40, contraction: 0, churn: 0 },
      { month: '2026-03', mrr: 40, new: 0, expansion: 0, contraction: 100, churn: 50 }, { month: '2026-04', mrr: 100, new: 60, expansion: 0, contraction: 0, churn: 0 },
    ]);
  });
});

describe('health', () => {
  const calm: Signals = { daysSinceActivity: 20, openTickets: 0, urgentTickets: 0, overdueDays: 0, survey: null, reduced: false, paused: false, ending: false, months: 3 };
  it('adds up plain facts', () => {
    expect(healthOf(calm)).toEqual({ score: 70, level: 'good', factors: [] });
    // Nothing logged is not a warning, or a new workspace would start with everyone on watch.
    expect(healthOf({ ...calm, daysSinceActivity: null })).toMatchObject({ score: 70, factors: [] });
    expect(healthOf({ ...calm, survey: 'happy', daysSinceActivity: 1, months: 14 }).score).toBe(100);
    const bad = healthOf({ ...calm, survey: 'unhappy', overdueDays: 40, openTickets: 9 });
    expect(bad).toMatchObject({ score: 5, level: 'risk' });
    expect(bad.factors.reduce((n, f) => n + f.points, 70)).toBe(5);
    expect(healthOf({ ...calm, ending: true, survey: 'unhappy', overdueDays: 90 }).score).toBe(0);
  });
});

describe('delivery failures', () => {
  it.each([
    ['5.1.1', 'user unknown', true], ['550', '550 5.1.1 The email account that you tried to reach does not exist', true], ['550', '550 no such user', true], ['5.2.1', '', true],
    ['5.2.2', 'mailbox full', false], ['5.7.1', 'user unknown to our spam filter', false], ['550', '550 5.7.26 unauthenticated mail', false], ['550', '550 message rejected as spam', false], ['4.4.1', 'user unknown', false], ['421', '421 try later', false],
  ])('%s %s', (status, text, dead) => expect(isDeadAddress(status, text)).toBe(dead));
  const report = (action = 'failed') => ['From: mailer-daemon@x.test', 'Message-ID: <report@x.test>', 'Content-Type: multipart/report; boundary=b', '', '--b', 'Content-Type: message/delivery-status', '', 'Reporting-MTA: dns; x.test', '', 'Final-Recipient: rfc822; Gone@Cust.test',
    `Action: ${action}`, 'Status: 5.1.1', 'Diagnostic-Code: smtp; 550 5.1.1', ' no such user', '', '--b', 'Content-Type: message/rfc822', '', 'Message-ID: <original@acme.test>', 'X-Veska: log-1', 'Subject: Hi', '', '--b--'].join('\r\n');
  it('reads a report', () => {
    expect(readReport(report(), 'X-Veska')).toEqual({ recipient: 'gone@cust.test', status: '5.1.1', reason: '550 5.1.1 no such user', logId: 'log-1', messageId: '<original@acme.test>' });
    expect(readReport(report('delayed'), 'X-Veska')).toBeNull();
    expect(readReport('Hello', 'X-Veska')).toBeNull();
  });
});
