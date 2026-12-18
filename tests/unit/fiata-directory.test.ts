import { describe, expect, it } from 'vitest';
import { decodeFiataEmail, parseFiataDirectoryPage } from '../../server/adapters/fiata-directory';

const PAGE = `
<h2 class="p-4 font-semibold">Individual Members</h2>
<ul>
  <li>
    <h3 data-id="abc-123">FENEX - NETHERLANDS ASSOCIATION</h3>
    <dl>
      <dt class="sr-only">Postal Address</dt>
      <dd class="text-sm select-all"><div>Postbus 3008 NL-2700 KS ZOETERMEER NETHERLANDS</div></dd>
      <dt class="sr-only">email</dt>
      <dd class="text-sm select-all"><a href="/cdn-cgi/l/email-protection" class="__cf_email__" data-cfemail="9ae9fff9e8ffebfbf8e3fbfbffdaecfff4feebb4fbf9">[email protected]</a></dd>
      <div class="flex gap-1"><dt class="text-sm w-6">tel.</dt><dd class="text-sm select-all">+31 88 456 7400</dd></div>
      <dt class="sr-only">website</dt>
      <dd class="text-sm">http://www.fenex.nl</dd>
    </dl>
    <h4>Responsible persons</h4>
    <div class="py-1 px-4 text-sm"><span class="select-all">Jochem Sprenger</span>, <span class="text-slate-700 select-all">Manager</span></div>
    <div class="py-1 px-4 text-sm"><span class="select-all">Vat Cuno</span>, <span class="text-slate-700 select-all">President</span></div>
  </li>
</ul>
<h2 class="p-4 font-semibold">Association Members</h2>
<ul>
  <li>
    <h3 data-id="def-456">BIFA</h3>
    <dl>
      <dt class="sr-only">email</dt>
      <dd><a href="mailto:info@bifa.org">info@bifa.org</a></dd>
    </dl>
  </li>
</ul>
`;

describe('fiata directory parser', () => {
  it('decodes the cloudflare email payload', () => {
    expect(decodeFiataEmail('9ae9fff9e8ffebfbf8e3fbfbffdaecfff4feebb4fbf9')).toContain('@');
  });

  it('parses a member into a directory row', () => {
    const rows = parseFiataDirectoryPage('nl', PAGE);
    expect(rows).toHaveLength(2);
    const fenex = rows[0]!;
    expect(fenex).toMatchObject({ source: 'fiata', country: 'NL', name: 'FENEX - NETHERLANDS ASSOCIATION', website: 'http://www.fenex.nl', section: 'Individual Members' });
    expect(fenex.phones).toEqual(['+31 88 456 7400']);
    expect(fenex.persons).toEqual([{ name: 'Jochem Sprenger', title: 'Manager' }, { name: 'Vat Cuno', title: 'President' }]);
    expect(fenex.address).toContain('ZOETERMEER');
    expect(fenex.emails).toHaveLength(1);
  });

  it('falls back to mailto links when there is no cloudflare payload', () => {
    const rows = parseFiataDirectoryPage('gb', PAGE);
    expect(rows[1]!.emails).toEqual(['info@bifa.org']);
    expect(rows[1]!.section).toBe('Association Members');
  });
});
