import { describe, expect, it } from 'vitest';
import { manualSentTargets, type ManualSentCenterMatch } from '../../src/main/services/inbox-net.service';

const center = (id: number, email: string): ManualSentCenterMatch => ({
  id,
  email,
  centerReference: { contactId: id, customerId: `customer-${id}` },
});

describe('manual sent campaign stop mapping', () => {
  it('maps recipients to center contacts once and keeps unrelated local contacts', () => {
    const centerByEmail = new Map<string, ManualSentCenterMatch>([
      ['buyer@acme.test', center(7, 'buyer@acme.test')],
      ['ap@acme.test', center(7, 'ap@acme.test')],
    ]);
    const targets = manualSentTargets(
      ['buyer@acme.test', 'AP@acme.test', 'unknown@example.test'],
      [1, 7],
      centerByEmail,
      '["center","user"]',
    );
    expect(targets).toEqual([
      { contactId: 7, centerReference: { contactId: 7, customerId: 'customer-7' }, centerScope: '["center","user"]' },
      { contactId: 1 },
    ]);
  });

  it('does not merge a local contact with a different center contact id', () => {
    const centerByEmail = new Map<string, ManualSentCenterMatch>([['buyer@acme.test', center(9, 'buyer@acme.test')]]);
    expect(manualSentTargets(['buyer@acme.test'], [1], centerByEmail, null)).toEqual([
      { contactId: 9, centerReference: { contactId: 9, customerId: 'customer-9' } },
      { contactId: 1 },
    ]);
  });
});
