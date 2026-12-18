import { AssistantReminders } from '../../components/AssistantReminders';
import './assistant.css';

/** 任务页：只展示可执行任务和结构化卡片，不再承载聊天输入。 */
export function AssistantTasksPage() {
  return <div className="assistant-tasks-page" aria-label="任务">
    <AssistantReminders variant="workspace" />
  </div>;
}
