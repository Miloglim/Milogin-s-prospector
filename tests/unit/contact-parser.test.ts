import { describe, expect, it } from 'vitest';
import {
  appendUniqueContacts,
  contactsToTsv,
  parseContacts,
  type ParsedContact,
} from '../../src/shared/contact-parser';

function contact(overrides: Partial<ParsedContact> = {}): ParsedContact {
  return { name: '', title: '', email: '', phone: '', tag: '', ...overrides };
}

describe('contact parser', () => {
  it('splits copied contacts by blank lines and keeps email, phone, and tag', () => {
    const parsed = parseContacts([
      '张伟',
      '销售经理',
      'zhang@example.com',
      '+86 138 0000 0000',
      '采购',
      '',
      '李娜',
      '+1 (555) 010-2000',
      'VIP',
    ].join('\n'));

    expect(parsed).toEqual([
      contact({ name: '张伟', title: '销售经理', email: 'zhang@example.com', phone: '+86 138 0000 0000', tag: '采购' }),
      contact({ name: '李娜', phone: '+1 (555) 010-2000', tag: 'VIP' }),
    ]);
  });

  it('ignores blocks without an email or phone and blocks with a single line', () => {
    const parsed = parseContacts([
      '只有公司',
      '',
      '王强',
      '没有联系方式',
      '',
      '赵敏',
      'zhao@example.com',
      '+44 20 7946 0958',
    ].join('\n'));

    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ name: '赵敏', email: 'zhao@example.com' });
  });

  it('drops website and social URLs so they do not become titles or tags', () => {
    const parsed = parseContacts([
      '张伟',
      'https://www.example.com/about',
      'zhang@example.com',
      'buyer@example.com',
      '+86 138 0000 0000',
      '采购',
      '',
      '李娜',
      'linkedin.com/in/lina',
      'lina@example.org',
      'VIP',
    ].join('\n'));

    expect(parsed).toEqual([
      contact({ name: '张伟', email: 'zhang@example.com', phone: '+86 138 0000 0000', tag: '采购' }),
      contact({ name: '李娜', email: 'lina@example.org', tag: 'VIP' }),
    ]);
  });

  it('exports only visible columns, in order, with company metadata and optional header', () => {
    const rows = [contact({ name: '张伟', email: 'zhang@example.com', phone: '+86 138' })];

    expect(contactsToTsv(rows, {
      columns: ['company', 'name', 'email', 'phone'],
      company: ' 宁波外贸 ',
    })).toBe('公司\t姓名\t邮箱\t电话\n宁波外贸\t张伟\tzhang@example.com\t+86 138');

    expect(contactsToTsv(rows, {
      columns: ['name', 'email'],
      skipHeader: true,
    })).toBe('张伟\tzhang@example.com');
  });

  it('deduplicates added contacts by email while keeping no-email entries', () => {
    const existing = [
      contact({ name: '张伟', email: 'zhang@example.com' }),
      contact({ name: '李娜', phone: '+1 555' }),
    ];
    const result = appendUniqueContacts(existing, [
      contact({ name: '重复', email: 'zhang@example.com' }),
      contact({ name: '王强', email: 'wang@example.com' }),
      contact({ name: '无邮箱', phone: '+44 20' }),
    ]);

    expect(result.added).toBe(2);
    expect(result.skipped).toBe(1);
    expect(result.contacts.map(item => item.name)).toEqual(['王强', '无邮箱', '张伟', '李娜']);
  });
});
