import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/main/logger', () => ({ Log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('imapflow', () => ({ ImapFlow: class {} }));

import { bodyUidLocator } from '../../src/main/services/inbox-net.service';

describe('inbox body uid locator', () => {
  it('reads the synthetic uid stored when the server omits Message-ID', () => {
    expect(bodyUidLocator('uid:123')).toBe(123);
    expect(bodyUidLocator('uid:9007199254740991')).toBe(9007199254740991);
  });

  it('ignores real Message-IDs, empty ids and invalid uids', () => {
    expect(bodyUidLocator('<abc@example.test>')).toBeNull();
    expect(bodyUidLocator(null)).toBeNull();
    expect(bodyUidLocator('uid:0')).toBeNull();
    expect(bodyUidLocator('uid:abc')).toBeNull();
  });
});
