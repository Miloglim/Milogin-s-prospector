export type ContactColumnKey =
  | 'company'
  | 'name'
  | 'title'
  | 'email'
  | 'phone'
  | 'type'
  | 'country'
  | 'tag';

export interface ParsedContact {
  name: string;
  title: string;
  email: string;
  phone: string;
  tag: string;
}

export const CONTACT_COLUMN_LABELS: Record<ContactColumnKey, string> = {
  company: '公司',
  type: '类型',
  country: '国家',
  name: '姓名',
  title: '职位',
  email: '邮箱',
  phone: '电话',
  tag: '标签',
};

export const DEFAULT_CONTACT_COLUMNS: ContactColumnKey[] = [
  'company',
  'name',
  'title',
  'email',
  'phone',
  'type',
  'country',
  'tag',
];

export interface ContactTsvOptions {
  columns: readonly ContactColumnKey[];
  company?: string;
  type?: string;
  country?: string;
  skipHeader?: boolean;
}

function isPhoneLine(line: string): boolean {
  return /^\+\d[\d\s\-().]*$/.test(line);
}

const URL_LINE = /^(?:https?:\/\/|www\.)\S+$/i;
const BARE_DOMAIN_LINE = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?$/i;

/** 外贸通卡片可能夹带公司网址或社交主页；它们不是姓名、职位或标签。 */
export function isContactUrlLine(line: string): boolean {
  if (line.includes('@')) return false;
  return URL_LINE.test(line) || BARE_DOMAIN_LINE.test(line);
}

/** 外贸通联系人卡片复制后通常以空行分隔；按邮箱优先、纯电话兜底识别。 */
export function parseContacts(text: string): ParsedContact[] {
  const blocks = text.split(/\n\s*\n/).filter(block => block.trim());
  const contacts: ParsedContact[] = [];

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map(line => line.trim())
      .filter(line => line && !isContactUrlLine(line));
    if (lines.length < 2) continue;

    const emailIndex = lines.findIndex(line => line.includes('@'));
    const phoneIndex = lines.findIndex(isPhoneLine);
    if (emailIndex === -1 && phoneIndex === -1) continue;

    const index = emailIndex !== -1 ? emailIndex : phoneIndex;
    const before = lines.slice(0, index);
    const after = lines.slice(index + 1);
    const email = emailIndex !== -1 ? (lines[emailIndex] ?? '') : '';
    const phone = emailIndex !== -1
      ? after.filter(isPhoneLine).join(' / ')
      : (lines[phoneIndex] ?? '');
    const tag = after
      .filter(line => !isPhoneLine(line) && !line.includes('@') && line.toLowerCase() !== 'icon')
      .pop() ?? '';

    contacts.push({
      name: before[0] ?? '',
      title: before.slice(1).join(' '),
      email,
      phone,
      tag,
    });
  }

  return contacts;
}

export function contactsToTsv(contacts: readonly ParsedContact[], options: ContactTsvOptions): string {
  const valueFor = (column: ContactColumnKey, contact: ParsedContact): string => {
    switch (column) {
      case 'company': return options.company?.trim() ?? '';
      case 'type': return options.type ?? '';
      case 'country': return options.country?.trim() ?? '';
      case 'name': return contact.name;
      case 'title': return contact.title;
      case 'email': return contact.email;
      case 'phone': return contact.phone;
      case 'tag': return contact.tag;
    }
  };

  const rows = contacts.map(contact => options.columns.map(column => valueFor(column, contact)).join('\t'));
  if (options.skipHeader) return rows.join('\n');
  return [options.columns.map(column => CONTACT_COLUMN_LABELS[column]).join('\t'), ...rows].join('\n');
}

/** 继续添加时按邮箱去重；无邮箱的纯电话联系人保持独立。 */
export function appendUniqueContacts(
  existing: readonly ParsedContact[],
  incoming: readonly ParsedContact[],
): { contacts: ParsedContact[]; added: number; skipped: number } {
  const emails = new Set(existing.map(contact => contact.email).filter(Boolean));
  const fresh = incoming.filter(contact => !contact.email || !emails.has(contact.email));
  for (const contact of fresh) {
    if (contact.email) emails.add(contact.email);
  }
  return {
    contacts: [...fresh, ...existing],
    added: fresh.length,
    skipped: incoming.length - fresh.length,
  };
}
