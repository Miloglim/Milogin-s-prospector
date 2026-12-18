import { describe, expect, it } from 'vitest';
import { parseDirectoryCsv } from '../../tools/source-hub/lib/runner.mjs';

describe('source hub CSV lane', () => {
  it('parses the 航线 column and normalizes its value', () => {
    const { rows, skipped } = parseDirectoryCsv('公司,国家,航线\n宁波测试货代,CN, LatAm \n', 'csv-test');

    expect(skipped).toBe(0);
    expect(rows).toHaveLength(1);
    expect(rows[0].lane).toBe('latam');
  });

  it('turns an unsupported lane into an empty string without dropping the row', () => {
    const { rows, skipped } = parseDirectoryCsv('公司,国家,航线\n上海测试货代,CN,AIR\n', 'csv-test');

    expect(skipped).toBe(0);
    expect(rows).toHaveLength(1);
    expect(rows[0].lane).toBe('');
  });

  it('does not add a lane value when the CSV has no lane column', () => {
    const { rows } = parseDirectoryCsv('公司,国家\n深圳测试货代,CN\n', 'csv-test');

    expect(rows).toHaveLength(1);
    expect(rows[0].lane ?? '').toBe('');
  });
});
