/** Finds what a bank line most likely is. Pure: the caller loads the candidates. */

export interface Line { id: string; day: string; amount: number; description: string }

export interface Candidate {
  type: 'entry' | 'document';
  id: string;
  /** Cents as it would appear on the statement: money in is positive. */
  amount: number;
  day: string;
  label: string;
  number?: string | null;
  party?: string | null;
}

export interface Suggestion {
  type: Candidate['type'];
  id: string;
  label: string;
  amount: number;
  score: number;
  reason: string;
  /** Good enough to accept without looking: one clear answer that no other line wants. */
  sure: boolean;
}

const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
const flat = (s: string) => s.toUpperCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');
const FILLER = new Set(['LTD', 'LLC', 'INC', 'GMBH', 'CORP', 'LIMITED', 'COMPANY', 'PVT', 'PRIVATE', 'THE', 'AND', 'GROUP', 'SERVICES', 'PAYMENT', 'TRANSFER']);

/** INV-0012 is found in "PAYMENT INV0012 THANKS", but INV-1 is not found in "INV-12". */
export function mentionsNumber(description: string, number: string | null | undefined): boolean {
  const n = flat(number ?? '');
  if (n.length < 4 || !/\d/.test(n)) return false;
  const text = flat(description);
  for (let i = text.indexOf(n); i >= 0; i = text.indexOf(n, i + 1)) {
    const before = text[i - 1] ?? '';
    const after = text[i + n.length] ?? '';
    if (!/\d/.test(after) && !(/\d/.test(n[0]!) && /\d/.test(before))) return true;
  }
  return false;
}

/** Every real word of the name appears in the description. */
export function mentionsName(description: string, party: string | null | undefined): boolean {
  const split = (s: string) => s.toUpperCase().normalize('NFKD').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const words = split((party ?? '').replace(/@.*/, '')).filter((w) => w.length > 2 && !FILLER.has(w));
  const text = new Set(split(description));
  return words.length > 0 && words.join('').length >= 4 && words.every((w) => text.has(w));
}

function score(line: Line, c: Candidate): { score: number; reason: string } | null {
  if (Math.sign(line.amount) !== Math.sign(c.amount)) return null;
  const same = line.amount === c.amount;
  const number = mentionsNumber(line.description, c.number);
  const name = mentionsName(line.description, c.party);
  if (c.type === 'entry') {
    const apart = daysApart(line.day, c.day);
    if (!same || (apart > 14 && !number)) return null;
    return { score: number ? 100 : Math.round(94 - apart * 2), reason: number ? 'Already in the books, same number' : 'Already in the books, same amount' };
  }
  if (same && number) return { score: 100, reason: 'Same amount and number' };
  if (same && name) return { score: 92, reason: 'Same amount and name' };
  if (number && Math.abs(line.amount) < Math.abs(c.amount)) return { score: 75, reason: 'Same number, part payment' };
  if (same) return { score: 60, reason: 'Same amount' };
  return null;
}

const SURE = 88;

export function suggest(lines: Line[], candidates: Candidate[], limit = 3): Map<string, Suggestion[]> {
  const byAmount = new Map<number, Candidate[]>();
  for (const c of candidates) byAmount.set(c.amount, [...(byAmount.get(c.amount) ?? []), c]);
  const numbered = candidates.filter((c) => c.type === 'document' && c.number);
  const out = new Map<string, Suggestion[]>();
  const wanted = new Map<string, number>();
  for (const line of lines) {
    const pool = new Set([...(byAmount.get(line.amount) ?? []), ...numbered.filter((c) => mentionsNumber(line.description, c.number))]);
    const found = [...pool].flatMap((c) => {
      const s = score(line, c);
      return s ? [{ type: c.type, id: c.id, label: c.label, amount: s.reason.includes('part') ? line.amount : c.amount, ...s, sure: false }] : [];
    }).sort((a, b) => b.score - a.score).slice(0, limit);
    const [best, next] = found;
    if (best && best.score >= SURE && (!next || best.score - next.score >= 5)) {
      best.sure = true;
      wanted.set(best.id, (wanted.get(best.id) ?? 0) + 1);
    }
    out.set(line.id, found);
  }
  for (const list of out.values()) if (list[0]?.sure && wanted.get(list[0].id)! > 1) list[0].sure = false;
  return out;
}

export interface Rule { id: string; contains: string; direction: string; accountCode: string }

/** The longest matching text wins, so "AMAZON WEB SERVICES" beats "AMAZON". */
export function ruleFor(line: Pick<Line, 'amount' | 'description'>, rules: Rule[]): Rule | null {
  const text = line.description.toLowerCase();
  return rules
    .filter((r) => text.includes(r.contains.toLowerCase()) && (r.direction === 'any' || (r.direction === 'in') === line.amount > 0))
    .sort((a, b) => b.contains.length - a.contains.length)[0] ?? null;
}
