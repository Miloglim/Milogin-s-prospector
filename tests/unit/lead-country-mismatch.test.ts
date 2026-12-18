import { describe, expect, it } from 'vitest';
import { detectCountryMismatch, COUNTRY_MISMATCH_FLAG } from '../../server/core/lead-country';

describe('country mismatch detection', () => {
  it('does not flag a matching country', () => {
    expect(detectCountryMismatch('VN', '938/180 Nguyễn Thị Định, Cát Lái, Hồ Chí Minh, Vietnam')).toBe('');
  });

  it('flags a clearly different country named in the address', () => {
    expect(detectCountryMismatch('VN', '12 Main Street, Singapore 018956')).toBe(COUNTRY_MISMATCH_FLAG);
  });

  it('flags a US state plus ZIP under a non-US country', () => {
    expect(detectCountryMismatch('VN', 'Anton Blvd Suite 150, Costa Mesa, California, 92626')).toBe(COUNTRY_MISMATCH_FLAG);
  });

  it('keeps a US row unflagged', () => {
    expect(detectCountryMismatch('US', 'Anton Blvd Suite 150, Costa Mesa, California, 92626')).toBe('');
  });

  it('does not treat a bare postcode as a mismatch', () => {
    expect(detectCountryMismatch('VN', '12 Mạc Đĩnh Chi, Sài Gòn, Hồ Chí Minh 700000')).toBe('');
  });

  it('returns empty for unknown or missing data', () => {
    expect(detectCountryMismatch('', 'somewhere')).toBe('');
    expect(detectCountryMismatch('VN', '')).toBe('');
  });
});
