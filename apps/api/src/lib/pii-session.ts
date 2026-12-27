import { maskPII } from '@veska/core';

/**
 * Masks personal data across a whole agent run. maskPII numbers its placeholders from one on
 * every call, so on its own two different emails in two tool results would share a name and
 * the wrong one could be written back.
 */
export class PIISession {
  private toOriginal = new Map<string, string>();
  private toPlaceholder = new Map<string, string>();
  private counters = new Map<string, number>();

  mask(text: string): string {
    const { masked, mappings } = maskPII(text);
    return masked.replace(/\[REDACTED_([A-Z]+)_\d+\]/g, (placeholder, type: string) => {
      const original = mappings[placeholder];
      if (original === undefined) return placeholder;
      const known = this.toPlaceholder.get(original);
      if (known) return known;
      const n = (this.counters.get(type) ?? 0) + 1;
      this.counters.set(type, n);
      const name = `[REDACTED_${type}_${n}]`;
      this.toPlaceholder.set(original, name);
      this.toOriginal.set(name, original);
      return name;
    });
  }

  unmask(text: string): string {
    return text.replace(/\[REDACTED_[A-Z]+_\d+\]/g, (p) => this.toOriginal.get(p) ?? p);
  }

  /** Restore real values anywhere inside a tool input. */
  unmaskDeep<T>(value: T): T {
    if (typeof value === 'string') return this.unmask(value) as T;
    if (Array.isArray(value)) return value.map((v) => this.unmaskDeep(v)) as T;
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.unmaskDeep(v)])) as T;
    }
    return value;
  }

  get used(): boolean {
    return this.toOriginal.size > 0;
  }
}
