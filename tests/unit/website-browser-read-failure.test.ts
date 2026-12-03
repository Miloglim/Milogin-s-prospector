import { describe, expect, it } from 'vitest';
import { describeReadContactsFailure } from '../../src/shared/website-browser-errors';

describe('describeReadContactsFailure', () => {
  it('flags a stale main process when no IPC handler is registered', () => {
    const result = describeReadContactsFailure(
      new Error("Error invoking remote method 'websiteBrowser:readContacts': Error: No handler registered for 'websiteBrowser:readContacts'"),
    );
    expect(result).toEqual({
      code: 'STALE_MAIN',
      message: '程序已更新，请彻底退出后重新打开再读取',
    });
  });

  it('flags a stale main process when the IPC channel is not authorized', () => {
    const result = describeReadContactsFailure(new Error('IPC 通道未授权'));
    expect(result).toEqual({
      code: 'STALE_MAIN',
      message: '程序已更新，请彻底退出后重新打开再读取',
    });
  });

  it('returns INTERNAL with the detail for an ordinary error', () => {
    const result = describeReadContactsFailure(new Error('boom'));
    expect(result.code).toBe('INTERNAL');
    expect(result.message).toContain('boom');
  });

  it('never throws for non-Error values', () => {
    for (const value of ['plain string', undefined]) {
      expect(() => describeReadContactsFailure(value)).not.toThrow();
      expect(describeReadContactsFailure(value).code).toBe('INTERNAL');
    }
  });
});
