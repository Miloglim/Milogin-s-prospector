import { useEffect, useState } from 'react';
import { Button, Modal, message } from 'antd';
import { PlayCircleOutlined, WarningOutlined } from '@ant-design/icons';

interface InterruptedBatch {
  batchId: string;
  startedAt: string;
  mode: "live" | "test";
  pendingGroups: number;
  pendingRecipients: number;
}

export function InterruptedBatchPrompt() {
  const [batch, setBatch] = useState<InterruptedBatch | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [recovering, setRecovering] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const result = await window.api.invoke('send:getInterruptedBatch') as { success?: boolean; data?: InterruptedBatch | null };
        if (active && result?.success) {
          const next = result.data ?? null;
          setBatch(next && (next.pendingGroups > 0 || next.pendingRecipients > 0) ? next : null);
        }
      } catch {
        // Startup can race local database initialization; the next poll retries.
      }
    };
    void load();
    const timer = window.setInterval(load, 15_000);
    window.addEventListener('focus', load);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, []);

  const recover = async () => {
    setRecovering(true);
    try {
      const result = await window.api.invoke('send:resumeInterruptedBatch') as { success?: boolean; error?: string; data?: { queued?: number; queuedCount?: number } };
      if (!result?.success) {
        message.error(result?.error || '恢复失败');
        return;
      }
      message.success(`已恢复 ${result.data?.queued ?? 0} 组待发任务`);
      setBatch(null);
    } catch (error) {
      message.error(`恢复失败：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setRecovering(false);
    }
  };

  return <Modal
    open={!!batch && !dismissed}
    centered
    width={440}
    footer={null}
    closable={false}
    maskClosable={false}
    title={null}
    onCancel={() => setDismissed(true)}
  >
    <div className="pt-1">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-9 w-9 flex-none items-center justify-center rounded-full bg-amber-50 text-amber-600">
          <WarningOutlined />
        </span>
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold text-gray-900">恢复发送任务</h3>
          <p className="mt-1 text-[12px] leading-5 text-gray-500">
            上次退出时还有未发送的邮件。{batch?.mode === "test" ? "测试批次（不会真实外发）" : "真实发送批次"}
          </p>
        </div>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3 border-y border-gray-100 py-3 text-[12px]">
        <div><span className="block text-gray-400">待发组</span><strong className="mt-1 block text-[16px] font-semibold text-gray-900">{batch?.pendingGroups ?? 0}</strong></div>
        <div><span className="block text-gray-400">收件人</span><strong className="mt-1 block text-[16px] font-semibold text-gray-900">{batch?.pendingRecipients ?? 0}</strong></div>
      </div>
      <div className="mt-4 flex items-center justify-end gap-2">
        <Button onClick={() => setDismissed(true)}>稍后处理</Button>
        <Button type="primary" icon={<PlayCircleOutlined />} loading={recovering} onClick={() => { void recover(); }}>恢复发送</Button>
      </div>
    </div>
  </Modal>;
}
