import {useEffect, useRef, useState} from 'react';
import {Link, useNavigate} from 'react-router-dom';
import {FileText} from '@phosphor-icons/react';
import {botDesktopClient} from '../shared/bot-desktop-client';
import {dispatchBotsInvalidate, fetchBotPrefill, generateBotOperationId} from '../shared/bots-client';
import {useStore} from '../shared/store-context';
import {Btn} from '../shared/ui';
import {readableError} from '../shared/ui-errors';

export function ChatOrderAction({companyId, threadId}: {companyId: string; threadId: string}) {
  const navigate = useNavigate();
  const {syncAppliedOrder} = useStore();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [runId, setRunId] = useState('');
  const request = useRef<AbortController | null>(null);
  const desktop = botDesktopClient.isDesktopAvailable() && botDesktopClient.hasSchedulerSupport();
  useEffect(() => () => request.current?.abort(), []);

  async function generate() {
    if (!companyId) return setMessage('请先选择卖方公司。');
    if (!desktop) return setMessage('请在电脑桌面端生成单证。');
    if (busy) return;
    setBusy(true);
    setMessage('');
    const controller = new AbortController();
    request.current = controller;
    const {signal} = controller;
    let timer: number;
    const deadline = window.setTimeout(() => {
      controller.abort();
      setBusy(false);
      setMessage('等待时间较长，请重试查看生成进度。');
    }, 5 * 60_000);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      clearTimeout(deadline);
    }, {once: true});
    let id = runId;
    async function poll() {
      try {
        const task = await fetchBotPrefill(id, signal);
        if (signal.aborted) return;
        if (task.state === 'completed' && task.appliedQuoteId) {
          const outcome = await syncAppliedOrder(task.appliedQuoteId);
          if (signal.aborted) return;
          if (outcome === 'failed') {
            setMessage('订单已生成，暂时读不到最新内容，请重试查看订单。');
          } else if (outcome === 'dirty_blocked') {
            setMessage('订单已生成，请保存当前修改后重试打开。');
          } else {
            navigate(`/orders/${encodeURIComponent(task.appliedQuoteId)}/preview`, {state: {aiOrderNotice: {
              action: task.payload?.appliedAction, orderNumber: task.payload?.appliedOrderNumber,
              updateSummary: task.payload?.updateSummary,
            }}});
          }
        } else if (['queued', 'leased', 'waiting_device', 'retry_wait'].includes(task.state)) {
          timer = window.setTimeout(() => void poll(), 2000);
          return;
        } else {
          setRunId('');
          setMessage(task.state === 'cancelled' ? '生成已取消，可以重新生成。' :
            task.state === 'expired' ? '生成任务已过期，请重新生成。' :
            '单证未生成，请检查桌面端连接和聊天内容后重试。');
        }
      } catch {
        if (signal.aborted) return;
        setMessage('暂时读不到生成进度，请检查网络后重试。');
      }
      clearTimeout(deadline);
      setBusy(false);
    }
    if (!id) {
      try {
        const res = await botDesktopClient.triggerOwnRun({
          operationId: generateBotOperationId('prefill'), kind: 'order_prefill', threadId, companyId,
        });
        if (signal.aborted) return;
        if (!res.ok || !res.runId) throw new Error(res.error || '未能启动生成，请重试。');
        id = res.runId;
        setRunId(id);
        dispatchBotsInvalidate('chat-order-prefill');
      } catch (err) {
        if (signal.aborted) return;
        clearTimeout(deadline);
        setBusy(false);
        setMessage(readableError(err instanceof Error ? err.message : '', '未能生成单证，请稍后重试。'));
        return;
      }
    }
    await poll();
  }

  return (
    <div className="chat-prefill-bar" aria-label="生成单证">
      <Btn className="chat-prefill-btn" disabled={busy} onClick={() => void generate()}>
        <FileText size={14} weight="regular" aria-hidden="true"/>
        <span aria-live="polite">{busy ? '正在生成单证…' : runId ? '重试查看订单' : '生成单证'}</span>
      </Btn>
      {message && (
        <div className={`chat-prefill-feedback is-${desktop ? 'error' : 'info'}`} role={desktop ? 'alert' : 'status'}>
          <span>{message}</span>
          {!desktop && <Link className="bots-text-link" to="/bots">前往数字员工查看</Link>}
        </div>
      )}
    </div>
  );
}
