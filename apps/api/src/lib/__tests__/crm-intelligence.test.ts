import { describe, it, expect } from 'vitest';
import {
  scoreContact,
  findDuplicates,
  mergeContactRecords,
  buildForecast,
  assessDeal,
  nextRoundRobin,
  normEmail,
  INDUSTRY_PRESETS,
} from '../crm-intelligence.js';

const NOW = Date.parse('2026-11-09T12:00:00Z');
const daysAgo = (n: number) => new Date(NOW - n * 86_400_000).toISOString();
const inDays = (n: number) => new Date(NOW + n * 86_400_000).toISOString();

describe('scoreContact', () => {
  it('ranks an engaged decision maker on a business domain above a cold free-mail lead', () => {
    const hot = scoreContact(
      { id: '1', name: 'Ana', email: 'ana@acme.io', phone: '+1 555 0100', company: 'Acme', title: 'CEO', source: 'demo_request' },
      [{ type: 'meeting', createdAt: daysAgo(2) }, { type: 'email', createdAt: daysAgo(5) }],
      [{ id: 'd', value: 1000, status: 'open' }],
      NOW,
    );
    const cold = scoreContact({ id: '2', name: 'Bob', email: 'bob@gmail.com' }, [{ type: 'email', createdAt: daysAgo(120) }], [], NOW);
    expect(hot.grade).toBe('A');
    expect(hot.score).toBeGreaterThanOrEqual(75);
    expect(cold.grade).toBe('D');
    expect(cold.factors.find((f) => f.label.includes('90+'))?.points).toBeLessThan(0);
    expect(cold.factors.some((f) => f.label === 'Business email domain')).toBe(false);
  });

  it('clamps to 0..100 and explains every point', () => {
    const r = scoreContact({ id: '1', name: 'x' }, [], [], NOW);
    expect(r.score).toBe(0);
    const s = scoreContact({ id: '1', name: 'Ana', email: 'a@b.co', title: 'Founder' }, [], [], NOW);
    expect(s.factors.reduce((t, f) => t + f.points, 0)).toBe(s.score);
  });
});

describe('duplicates', () => {
  it('normalises gmail dots and plus tags', () => {
    expect(normEmail('J.Doe+crm@GoogleMail.com')).toBe('jdoe@gmail.com');
    expect(normEmail('j.doe+x@acme.io')).toBe('j.doe@acme.io');
  });

  it('groups transitively across email, phone and name+company', () => {
    const groups = findDuplicates([
      { id: 'a', name: 'Jane Doe', email: 'jane.doe@gmail.com' },
      { id: 'b', name: 'J Doe', email: 'janedoe+news@gmail.com', phone: '(555) 123-4567' },
      { id: 'c', name: 'Janet', phone: '+1 555 123 4567' },
      { id: 'd', name: 'Sam Lee', company: 'Acme Inc.' },
      { id: 'e', name: 'sam  lee', company: 'ACME INC' },
      { id: 'f', name: 'Unique Person', email: 'u@x.com' },
    ]);
    const sorted = groups.map((g) => [...g.ids].sort()).sort();
    expect(sorted).toEqual([['a', 'b', 'c'], ['d', 'e']]);
    const abc = groups.find((g) => g.ids.includes('a'))!;
    expect(abc.confidence).toBe('high');
    expect(abc.reasons).toEqual(['Same email', 'Same phone']);
    expect(groups.find((g) => g.ids.includes('d'))!.confidence).toBe('medium');
  });

  it('merge keeps primary values, fills blanks and unions tags', () => {
    const m = mergeContactRecords(
      { id: 'p', name: 'Jane', email: 'jane@acme.io', phone: null, tags: ['vip'], notes: 'n1' },
      [{ id: 'd', name: 'J', email: 'other@acme.io', phone: '555', tags: ['vip', 'event'], notes: 'n2' }],
    );
    expect(m.email).toBe('jane@acme.io');
    expect(m.phone).toBe('555');
    expect(m.tags).toEqual(['vip', 'event']);
    expect(m.notes).toBe('n1\n---\nn2');
  });
});

describe('buildForecast', () => {
  it('weights open pipeline by stage probability and buckets by close month', () => {
    const f = buildForecast([
      { id: '1', value: 1000, status: 'open', probability: 80, expectedCloseDate: '2026-12-15' },
      { id: '2', value: '500', status: 'open', probability: 20, expectedCloseDate: '2026-12-01' },
      { id: '3', value: 300, status: 'open', probability: 50, expectedCloseDate: null },
      { id: '4', value: 2000, status: 'won', createdAt: '2026-10-01', closedAt: '2026-10-31' },
      { id: '5', value: 100, status: 'lost' },
    ]);
    const dec = f.buckets.find((b) => b.period === '2026-12')!;
    expect(dec).toMatchObject({ pipeline: 1500, weighted: 900, commit: 1000, bestCase: 1000, dealCount: 2 });
    expect(f.buckets.at(-1)!.period).toBe('no_date');
    expect(f.totals.weighted).toBe(1050);
    expect(f.totals.won).toBe(2000);
    expect(f.winRate).toBe(0.5);
    expect(f.avgSalesCycleDays).toBe(30);
  });
});

describe('assessDeal', () => {
  it('flags a neglected deal past its close date and suggests re-engaging the timeline', () => {
    const h = assessDeal(
      { id: 'd', value: 5000, status: 'open', probability: 40, contactId: 'c', expectedCloseDate: daysAgo(3), stageChangedAt: daysAgo(60) },
      [{ type: 'call', createdAt: daysAgo(40) }],
      NOW,
    );
    expect(h.health).toBe('stalled');
    expect(h.score).toBeLessThan(50);
    expect(h.nextBestAction).toMatch(/re-engage|timeline/i);
  });

  it('rates an active deal with a scheduled next step as healthy', () => {
    const h = assessDeal(
      { id: 'd', value: 5000, status: 'open', probability: 60, contactId: 'c', expectedCloseDate: inDays(20), stageChangedAt: daysAgo(5) },
      [{ type: 'meeting', createdAt: daysAgo(1) }, { type: 'task', createdAt: daysAgo(1), dueAt: inDays(3) }],
      NOW,
    );
    expect(h.health).toBe('healthy');
    expect(h.score).toBe(100);
  });

  it('treats closed deals as closed', () => {
    expect(assessDeal({ id: 'd', value: 1, status: 'won' }).health).toBe('closed');
  });
});

describe('nextRoundRobin', () => {
  it('cycles through the pool and handles empty pools', () => {
    expect(nextRoundRobin(['a', 'b', 'c'], 2)).toEqual({ ownerId: 'c', nextIndex: 0 });
    expect(nextRoundRobin(['a', 'b'], 5)).toEqual({ ownerId: 'b', nextIndex: 0 });
    expect(nextRoundRobin([], 3)).toEqual({ ownerId: null, nextIndex: 3 });
  });
});

describe('industry presets', () => {
  it('every preset has ascending probabilities ending at 100 and unique keys', () => {
    expect(new Set(INDUSTRY_PRESETS.map((p) => p.key)).size).toBe(INDUSTRY_PRESETS.length);
    for (const p of INDUSTRY_PRESETS) {
      const probs = p.stages.map((s) => s.probability);
      expect(probs).toEqual([...probs].sort((a, b) => a - b));
      expect(probs.at(-1)).toBe(100);
    }
  });
});
