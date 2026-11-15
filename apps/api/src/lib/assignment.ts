// Lead assignment rules (territories). Pure matching; the router does the
// atomic round-robin pick in SQL.

export const RULE_FIELDS = [
  'country', 'region', 'city', 'industry', 'employee_count', 'source', 'title', 'email_domain', 'company', 'tags', 'lifecycle_stage',
] as const;
export const RULE_OPS = ['equals', 'not_equals', 'in', 'contains', 'ends_with', 'gte', 'lte', 'is_set'] as const;

export type RuleField = (typeof RULE_FIELDS)[number];
export type RuleOp = (typeof RULE_OPS)[number];
export interface Condition {
  field: RuleField;
  op: RuleOp;
  value?: unknown;
}
export interface Rule {
  id: string;
  priority: number;
  conditions: Condition[];
  ownerIds: string[];
  active?: boolean;
}

/** Flatten a contact (+ its company) into the fields rules can test. */
export function ruleRecord(contact: Record<string, unknown>, company: Record<string, unknown> = {}): Record<RuleField, unknown> {
  const email = String(contact['email'] ?? '').toLowerCase();
  return {
    country: contact['country'] ?? company['country'] ?? null,
    region: contact['region'] ?? null,
    city: company['city'] ?? null,
    industry: company['industry'] ?? null,
    employee_count: company['employeeCount'] != null ? Number(company['employeeCount']) : null,
    source: contact['source'] ?? null,
    title: contact['title'] ?? null,
    email_domain: email.includes('@') ? email.split('@')[1] : null,
    company: company['name'] ?? contact['company'] ?? null,
    tags: Array.isArray(contact['tags']) ? contact['tags'] : [],
    lifecycle_stage: contact['lifecycleStage'] ?? null,
  };
}

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();

export function conditionMatches(c: Condition, rec: Record<string, unknown>): boolean {
  const actual = rec[c.field];
  const list = Array.isArray(c.value) ? c.value : [c.value];
  if (c.op === 'is_set') return Array.isArray(actual) ? actual.length > 0 : actual != null && norm(actual) !== '';
  if (actual == null || (Array.isArray(actual) && actual.length === 0)) return c.op === 'not_equals';
  if (Array.isArray(actual)) {
    // tags: any tag satisfies equals/in/contains
    return actual.some((a) => conditionMatches({ ...c }, { ...rec, [c.field]: a }));
  }
  switch (c.op) {
    case 'equals': return norm(actual) === norm(c.value);
    case 'not_equals': return norm(actual) !== norm(c.value);
    case 'in': return list.some((v) => norm(v) === norm(actual));
    case 'contains': return list.some((v) => norm(v) !== '' && norm(actual).includes(norm(v)));
    case 'ends_with': return list.some((v) => norm(v) !== '' && norm(actual).endsWith(norm(v)));
    case 'gte': return Number(actual) >= Number(c.value);
    case 'lte': return Number(actual) <= Number(c.value);
    default: return false;
  }
}

/** First active rule (lowest priority number) whose conditions all match. */
export function pickRule<R extends Rule>(rules: R[], rec: Record<string, unknown>): R | undefined {
  return [...rules]
    .filter((r) => r.active !== false && r.ownerIds.length > 0)
    .sort((a, b) => a.priority - b.priority)
    .find((r) => r.conditions.every((c) => conditionMatches(c, rec)));
}

export function validateRule(b: Record<string, unknown>, creating: boolean): string | null {
  if (creating && !String(b['name'] ?? '').trim()) return 'name is required';
  if (b['priority'] !== undefined && !Number.isInteger(b['priority'])) return 'priority must be a whole number';
  if (b['ownerIds'] !== undefined) {
    const o = b['ownerIds'];
    if (!Array.isArray(o) || o.length === 0 || o.length > 100 || o.some((x) => typeof x !== 'string' || !x)) return 'ownerIds must be a list of 1 to 100 user ids';
  } else if (creating) return 'ownerIds is required';
  if (b['conditions'] !== undefined) {
    const cs = b['conditions'];
    if (!Array.isArray(cs) || cs.length > 20) return 'conditions must be a list of at most 20';
    for (const [i, raw] of cs.entries()) {
      const c = raw as Condition;
      if (!(RULE_FIELDS as readonly string[]).includes(c?.field)) return `condition ${i + 1}: field must be one of ${RULE_FIELDS.join(', ')}`;
      if (!(RULE_OPS as readonly string[]).includes(c?.op)) return `condition ${i + 1}: op must be one of ${RULE_OPS.join(', ')}`;
      if (c.op !== 'is_set' && (c.value == null || (Array.isArray(c.value) && c.value.length === 0))) return `condition ${i + 1}: value is required`;
      if ((c.op === 'gte' || c.op === 'lte') && !Number.isFinite(Number(c.value))) return `condition ${i + 1}: value must be a number`;
    }
  }
  return null;
}
