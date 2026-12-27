import { describe, expect, it, vi } from 'vitest';

vi.mock('../../shared.js', () => ({ sharedDb: { execute: vi.fn() } }));
import { PIISession } from '../pii-session.js';
import { can, requiredPermission } from '../permissions.js';

describe('personal data in an agent run', () => {
  it('gives each person one placeholder across messages and restores them', () => {
    const pii = new PIISession();
    const a = pii.mask('Write to ann@x.test');
    const b = pii.mask('Then bob@x.test, then ann@x.test');
    expect(a + b).not.toContain('@x.test');
    expect(pii.unmask(b)).toBe('Then bob@x.test, then ann@x.test');
    const [ann] = a.match(/\[REDACTED_\w+\]/)!;
    expect(pii.unmaskDeep({ to: [ann], n: 1 })).toEqual({ to: ['ann@x.test'], n: 1 });
  });
});

describe('permissions', () => {
  it('lets write imply read, but not the reverse', () => {
    expect(can(['crm:write'], 'crm:read')).toBe(true);
    expect(can(['crm:read'], 'crm:write')).toBe(false);
    expect(can(['*'], 'settings:write')).toBe(true);
    expect(can([], 'crm:read')).toBe(false);
  });
  it('protects channels while letting everyone link their own account', () => {
    expect(requiredPermission('PUT', '/channels/slack')).toBe('settings:write');
    expect(requiredPermission('POST', '/channels/links/code')).toBeNull();
    expect(requiredPermission('POST', '/workflows')).toBe('workflows:write');
  });
});
