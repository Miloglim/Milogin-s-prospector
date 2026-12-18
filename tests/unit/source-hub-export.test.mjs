import { describe, expect, it } from 'vitest';
import { laneForCountry, laneMatches, mergeImportRows, toImportRow } from '../../tools/source-hub/lib/export-map.mjs';

describe('source hub export mapping', () => {
  it('maps a pool row to the Prospector import contract', () => {
    const row = toImportRow({
      companyName: '  Pacific Cargo  ',
      country: 'pe',
      website: 'https://pacific.example',
      emails: ['SALES@PACIFIC.EXAMPLE'],
      phones: ['+51 999 000'],
      persons: [{ name: 'Ana', title: 'Sales' }],
      source: 'fiata',
    }, 'latam');

    expect(row).toMatchObject({
      companyName: 'Pacific Cargo',
      country: 'PE',
      customerType: '代理',
      name: 'Ana',
      title: 'Sales',
      phone: '+51 999 000',
      email: 'sales@pacific.example',
      sourceLevel1: 'FIATA',
      sourceLevel2: 'FIATA · 拉美',
    });
  });

  it('filters countries by the selected lane', () => {
    expect(laneMatches('latam', 'PE')).toBe(true);
    expect(laneMatches('latam', 'DE')).toBe(false);
    expect(laneMatches('', 'DE')).toBe(true);
  });

  it('assigns a lane from the source country', () => {
    expect(laneForCountry('PE')).toBe('latam');
    expect(laneForCountry('fr')).toBe('eu');
    expect(laneForCountry('ZZ')).toBe('');
  });

  it('merges duplicate companies without replacing existing contact fields', () => {
    const rows = mergeImportRows([
      toImportRow({ companyName: 'Acme Logistics', country: 'DE', emails: ['a@acme.de'], source: 'fiata' }, 'eu'),
      toImportRow({ companyName: 'Acme Logistics', country: 'DE', phones: ['+49 1'], website: 'https://acme.de', source: 'fiata' }, 'eu'),
    ]);

    expect(rows).toHaveLength(1);
    expect(rows[0].email).toBe('a@acme.de');
    expect(rows[0].phone).toBe('+49 1');
    expect(rows[0].website).toBe('https://acme.de');
  });
});
