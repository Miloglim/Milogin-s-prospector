import { useEffect, useState } from 'react';
import { useSharedAssistantPulse } from '../../hooks/useAssistantPulse';
import { jumpToAssistantTarget } from '../../lib/assistant-navigation';
import { useOptionalIdentity } from '../../IdentityContext';
import { DEV_ASSISTANT_MOCK_EVENT, readAssistantMock } from '../../lib/dev-assistant-mock';
import type { AssistantReminder } from '../../../shared/assistant';

/** The assistant's best next step, centered inside the app title bar. */
export function AssistantNextAction() {
  const pulse = useSharedAssistantPulse();
  const userId = useOptionalIdentity()?.identity?.userId ?? null;
  const [mock, setMock] = useState<AssistantReminder[] | null>(() => import.meta.env.DEV ? readAssistantMock(userId) : null);
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const sync = () => setMock(readAssistantMock(userId));
    sync();
    window.addEventListener(DEV_ASSISTANT_MOCK_EVENT, sync);
    return () => window.removeEventListener(DEV_ASSISTANT_MOCK_EVENT, sync);
  }, [userId]);
  const reminders = mock ?? pulse?.snapshot?.reminders ?? [];
  if (reminders.length === 0) return null;

  const top = [...reminders].sort((left, right) =>
    left.priority - right.priority || Date.parse(right.createdAt) - Date.parse(left.createdAt),
  )[0]!;
  const remaining = reminders.length - 1;

  return <button type="button" className="assistant-title-action" title={top.detail}
    onClick={() => jumpToAssistantTarget(top.target, top.reminderId)}>
    <span className="assistant-title-action-label">下一步</span>
    <span className="assistant-title-action-text">{top.title}</span>
    {remaining > 0 && <span className="assistant-title-action-count">+{remaining}</span>}
  </button>;
}
