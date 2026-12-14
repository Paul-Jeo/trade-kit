import {useState} from 'react';
import {uid} from '../domain';
import {useStore} from '../shared/store-context';
import {Btn, Modal} from '../shared/ui';
import {createCrmLog, upsertFollowup} from './logs';
import {patchCustomerCrm} from './writeback';
import {bumpCustomerWriteEpoch, bumpFeishuSyncEpoch} from './feishu-sync-state';
import type {Notify} from '../shared/ui-interactions';
import {readableError} from '../shared/ui-errors';
import {saveFeishuLog} from './feishu-client';
import type {PushUpdates} from './useFeishuWrites';

type LogDraft = {channel: string; action: string; summary: string; detail: string; owner: string; pendingLogId?: string};
const emptyLog: LogDraft = {channel: 'Meta Messenger', action: '日常跟进', summary: '', detail: '', owner: '彭鑫宇'};

export function useFollowupDrafts() {
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [pending, setPending] = useState<'local' | 'remote' | null>(null);
  const [pausedId, setPausedId] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, LogDraft>>({});
  const key = customerId ?? '';
  const draft = drafts[key] ?? emptyLog;

  function select(id: string) {
    setCustomerId(id);
    setPausedId(null);
  }

  function patch(changes: Partial<LogDraft>) {
    setDrafts(prev => ({...prev, [key]: {...(prev[key] ?? emptyLog), ...changes}}));
  }

  function close(keep = false) {
    if (keep) setPausedId(key);
    else setDrafts(({[key]: removed, ...rest}) => rest);
    setCustomerId(null);
  }

  return {customerId, pausedId, draft, select, patch, close, pending, setPending};
}

export function FollowupModal({form, pushUpdatesToFeishu, notify}: {
  form: ReturnType<typeof useFollowupDrafts>;
  pushUpdatesToFeishu: PushUpdates;
  notify: Notify;
}) {
  const {data, setData, flush} = useStore();
  const customers = data.customers ?? [];
  const {customerId, draft, select, patch, close, pending, setPending} = form;
  const [error, setError] = useState('');
  const saving = pending === 'local';

  function failed(text: string) {
    setError(text);
    notify({text, kind: 'error'});
  }

  async function submit() {
    if (pending) return;
    const cust = customers.find(c => c.id === customerId);
    if (!cust) return notify({text: '请先选择关联客户', kind: 'error'});
    if (!draft.summary.trim()) return notify({text: '请填写跟进摘要', kind: 'error'});
    setPending('local');
    setError('');
    try {
      const queued = draft.pendingLogId && data.crmLogs?.some(log => log.id === draft.pendingLogId);
      if (!queued && !(await flush())) {
        return failed('当前页面还有未保存的修改。可先点「保留草稿并收起」，处理顶部提示后再回来提交。');
      }
      const id = draft.pendingLogId || uid();
      if (!draft.pendingLogId) patch({pendingLogId: id});
      const log = {
        customerName: cust.name, channel: draft.channel, actionType: draft.action,
        summary: draft.summary.trim(), detail: draft.detail.trim(), owner: draft.owner.trim() || emptyLog.owner,
      };
      const entry = createCrmLog({...log, id, customerId: cust.id});
      const latestSummary = `${entry.time} ${entry.owner}（${entry.channel}）：${entry.summary}`;
      const lastInteraction = new Date().toISOString();
      setData(d => ({
        ...d, crmLogs: upsertFollowup(d.crmLogs ?? [], entry),
        customers: (d.customers ?? []).map(c => c.id === cust.id ? patchCustomerCrm(c, {lastInteraction, latestSummary}) : c),
      }));
      if (!(await flush())) {
        return failed('跟进日志暂未保存到服务器。草稿已保留，可再点「保存跟进记录」重试。若需要刷新，请先点「保留草稿并收起」。');
      }
      close();
      bumpCustomerWriteEpoch(cust.id);
      const recordId = cust.crm?.recordId;
      if (!recordId || !/^rec[A-Za-z0-9_-]+$/.test(recordId)) return notify(`已为「${cust.name}」记入并保存跟进日志`);

      // Another draft can be opened, edited or dismissed while the first receipt is pending.
      setPending('remote');
      bumpFeishuSyncEpoch();
      try {
        const result = await saveFeishuLog({...log, customerRecordId: recordId});
        bumpFeishuSyncEpoch();
        const remote = result.recordId?.trim();
        if (remote) {
          setData(d => ({...d, crmLogs: upsertFollowup(d.crmLogs ?? [], {...entry, id: `feishu-log-${remote}`}, id)}));
          void flush();
        }
        pushUpdatesToFeishu([{customerId: cust.id, recordId, latestSummary}], `已为「${cust.name}」记入跟进日志`);
      } catch (e) {
        const reason = readableError(e instanceof Error ? e.message : '', '连接失败');
        notify({text: `已为「${cust.name}」保存到本工作台，但暂未回写飞书（${reason}）`, kind: 'error'});
      }
    } finally {
      setPending(null);
    }
  }

  return (
    <Modal title="记一笔跟进日志" subtitle="记录沟通渠道、关键报价或推进动作，保存后会直接显示在该客户的跟进时间线里。" onClose={() => { if (!saving) close(); }}>
      <div className="crm-log-form">
        <label className="form-field">
          <span>关联客户</span>
          <select disabled={saving} value={customerId ?? ''} onChange={e => select(e.target.value)}>
            <option value="">请选择客户</option>
            {customers.filter(c => !c.disabled).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
        <div className="crm-form-2">
          <label className="form-field">
            <span>沟通渠道</span>
            <select disabled={saving} value={draft.channel} onChange={e => patch({channel: e.target.value})}>
              <option value="Meta Messenger">Meta Messenger</option>
              <option value="WhatsApp">WhatsApp</option>
              <option value="Gmail / 邮件">Gmail / 邮件</option>
              <option value="电话 / 视频看仓">电话 / 视频看仓</option>
            </select>
          </label>
          <label className="form-field">
            <span>动作类型</span>
            <select disabled={saving} value={draft.action} onChange={e => patch({action: e.target.value})}>
              <option value="日常跟进">日常跟进</option>
              <option value="发送报价">发送报价</option>
              <option value="核对运费/条款">核对运费/条款</option>
              <option value="视频看仓/促单">视频看仓/促单</option>
              <option value="沉默激活">沉默激活</option>
            </select>
          </label>
        </div>
        <label className="form-field">
          <span>跟进摘要 *</span>
          <input disabled={saving} maxLength={1000} value={draft.summary} onChange={e => patch({summary: e.target.value})} placeholder="例如：已发 JA 715W FOB 报价 $0.082/W，对方本周确认数量" />
        </label>
        <label className="form-field">
          <span>详细记录与报价</span>
          <textarea disabled={saving} maxLength={4000} className="paste-area" rows={3} value={draft.detail} onChange={e => patch({detail: e.target.value})} placeholder="可填具体报价单号、型号、底价策略或客户顾虑" />
        </label>
        <label className="form-field">
          <span>跟进人</span>
          <input disabled={saving} maxLength={100} value={draft.owner} onChange={e => patch({owner: e.target.value})} />
        </label>
        {error && <p className="inline-error" role="alert">{error}</p>}
        <div className="modal-actions">
          <Btn disabled={saving} onClick={() => close()}>放弃并关闭</Btn>
          {error && <Btn disabled={saving} onClick={() => close(true)}>保留草稿并收起</Btn>}
          <Btn primary disabled={!!pending} onClick={() => void submit()}>
            {saving ? '保存中…' : pending ? '上一笔正在写入飞书…' : '保存跟进记录'}
          </Btn>
        </div>
      </div>
    </Modal>
  );
}
