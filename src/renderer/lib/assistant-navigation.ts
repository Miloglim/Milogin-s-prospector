/** Shared deep links for assistant reminder cards and the global next-action strip. */
export function jumpToAssistantTarget(target: string, reminderId?: string): void {
  if (target === 'team_review') { window.location.hash = '#/team?section=workspace'; return; }
  if (target.startsWith('inbox-center:')) {
    const [key, contactId, customerId] = target.slice('inbox-center:'.length).split('|');
    const params = new URLSearchParams();
    if (key?.trim()) params.set('centerMail', key.trim());
    if (contactId?.trim()) params.set('centerContact', contactId.trim());
    if (customerId?.trim()) params.set('centerCustomer', customerId.trim());
    window.location.hash = params.size ? `#/inbox?${params.toString()}` : '#/inbox';
    return;
  }
  if (target.startsWith('inbox-search:')) {
    const search = target.slice('inbox-search:'.length).trim();
    window.location.hash = search ? `#/inbox?search=${encodeURIComponent(decodeURIComponent(search))}` : '#/inbox';
    return;
  }
  if (target.startsWith('assistant:')) {
    const task = target.slice('assistant:'.length).trim();
    window.location.hash = task ? `#/assistant?task=${encodeURIComponent(task)}` : '#/assistant';
    return;
  }
  if (target.startsWith('inbox:')) {
    const [id, contactId, customerId] = target.slice(6).split('|');
    const params = new URLSearchParams();
    if (id?.trim()) params.set('detail', id.trim());
    if (contactId?.trim()) params.set('centerContact', contactId.trim());
    if (customerId?.trim()) params.set('centerCustomer', customerId.trim());
    if (reminderId?.trim()) params.set('assistantItem', reminderId.trim());
    window.location.hash = !id || id.startsWith('mock') || !params.size ? '#/inbox' : `#/inbox?${params.toString()}`;
    return;
  }
  if (target.startsWith('customers:')) {
    const [, customerId, contactId] = target.split(':');
    window.location.hash = customerId
      ? `#/customers?view=table&centerCustomer=${encodeURIComponent(customerId)}${contactId && contactId !== '0' ? `&centerContact=${encodeURIComponent(contactId)}` : ''}`
      : '#/customers?view=table';
  }
}
