import './leads-query.css';

interface ContactRow {
  key: string;
  name: string;
  email: string;
  phone: string;
  address: string;
}

function rows(emails: string[], phones: string[], address?: string): ContactRow[] {
  const byEmail = emails.map((email, index) => ({
    key: `email:${index}:${email}`,
    name: email.split('@')[0] || '邮箱联系人',
    email,
    phone: phones[index] ?? phones[0] ?? '',
    address: address ?? '',
  }));
  if (byEmail.length) return byEmail;
  return phones.map((phone, index) => ({
    key: `phone:${index}:${phone}`,
    name: '公司电话',
    email: '',
    phone,
    address: address ?? '',
  }));
}

export function LeadContactTable({ emails, phones, address, loading }: { emails: string[]; phones: string[]; address?: string; loading?: boolean }) {
  const list = rows(emails, phones, address);
  if (!list.length) return <div className="lead-query-no-email">{loading ? '正在读取联系方式…' : '暂无公开邮箱'}</div>;
  return (
    <table className="lead-query-contact-table">
      <thead><tr><th style={{ width: 120 }}>联系人</th><th>邮箱</th><th style={{ width: 150 }}>电话</th><th style={{ width: 220 }}>地址</th></tr></thead>
      <tbody>
        {list.map(contact => (
          <tr key={contact.key}>
            <td>{contact.name}</td>
            <td>{contact.email ? <span className="lead-query-email">{contact.email}</span> : '—'}</td>
            <td>{contact.phone || '—'}</td>
            <td className="lead-query-muted">{contact.address || '—'}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
