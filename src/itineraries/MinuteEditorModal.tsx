import {useMemo, useState} from 'react';
import {Check, Copy, Plus, Trash} from '@phosphor-icons/react';
import {uid, type Customer} from '../domain';
import {
  sameActionItems,
  type ItineraryItem,
  type MeetingActionItem,
  type MeetingMinute,
  type MeetingMinuteSyncSkipped,
  type MeetingMinuteWriteInput,
} from '../itinerary-types';
import {createMeetingMinute, updateMeetingMinute} from '../shared/itinerary-client';
import {Btn, Modal, preventImeSubmit} from '../shared/ui';
import {CustomerPicker} from './CustomerPicker';
import {
  formatDateTimeLabel,
  formatMinuteMarkdown,
  fromDatetimeLocalValue,
  parseAttendeesInput,
  toDatetimeLocalValue,
} from './schedule';

export function MinuteEditorModal({
  customers,
  itineraries,
  defaultOwner,
  initialCustomerId,
  initialItinerary,
  editing,
  onClose,
  onSaved,
}: {
  customers: readonly Customer[];
  itineraries: readonly ItineraryItem[];
  defaultOwner: string;
  initialCustomerId?: string;
  initialItinerary?: ItineraryItem | null;
  editing?: MeetingMinute | null;
  onClose: () => void;
  onSaved: (item: MeetingMinute, syncedEventId?: string, syncSkipped?: MeetingMinuteSyncSkipped) => void;
}) {
  const lockedCustomerId = !editing ? (initialCustomerId || initialItinerary?.customerId || '') : '';
  const [customerId, setCustomerId] = useState(
    editing?.customerId ?? initialItinerary?.customerId ?? initialCustomerId ?? '',
  );
  const [itineraryId, setItineraryId] = useState(
    editing?.itineraryId ?? initialItinerary?.id ?? '',
  );
  const [title, setTitle] = useState(
    editing?.title ?? (initialItinerary ? `${initialItinerary.title} · 会议纪要` : ''),
  );
  const [metAtLocal, setMetAtLocal] = useState(
    editing
      ? toDatetimeLocalValue(editing.metAt)
      : initialItinerary
        ? toDatetimeLocalValue(initialItinerary.startAt)
        : toDatetimeLocalValue(new Date().toISOString()),
  );
  const [location, setLocation] = useState(editing?.location ?? initialItinerary?.location ?? '');
  const [attendeesText, setAttendeesText] = useState(
    editing?.attendees.join('、')
      ?? (initialItinerary
        ? [...new Set([initialItinerary.owner, ...initialItinerary.attendees].filter(Boolean))].join('、')
        : defaultOwner),
  );
  const [summary, setSummary] = useState(editing?.summary ?? '');
  const [customerNeeds, setCustomerNeeds] = useState(editing?.customerNeeds ?? '');
  const [commercialSignals, setCommercialSignals] = useState(editing?.commercialSignals ?? '');
  const [nextFollowUpAt, setNextFollowUpAt] = useState(editing?.nextFollowUpAt ?? '');
  const [actionItems, setActionItems] = useState<MeetingActionItem[]>(editing?.actionItems ?? []);
  const [newActionText, setNewActionText] = useState('');
  const [newActionOwner, setNewActionOwner] = useState(defaultOwner);
  const [newActionDue, setNewActionDue] = useState('');
  const [syncToCrm, setSyncToCrm] = useState(!editing);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const customerItineraries = useMemo(
    () => itineraries.filter(item => !customerId || !item.customerId || item.customerId === customerId),
    [itineraries, customerId],
  );

  function addActionItem() {
    const text = newActionText.trim();
    if (!text) return;
    setActionItems(prev => [
      ...prev,
      {
        id: `act-${uid()}`,
        text,
        owner: newActionOwner.trim(),
        dueDate: newActionDue || null,
        done: false,
      },
    ]);
    setNewActionText('');
    setNewActionDue('');
  }

  function handleCustomerChange(nextId: string) {
    setCustomerId(nextId);
    if (itineraryId) {
      const linked = itineraries.find(item => item.id === itineraryId);
      if (linked?.customerId && linked.customerId !== nextId) {
        setItineraryId('');
      }
    }
  }

  async function copyDraftMarkdown() {
    const metAt = fromDatetimeLocalValue(metAtLocal) ?? new Date().toISOString();
    const customer = customers.find(c => c.id === customerId);
    const linked = itineraries.find(i => i.id === itineraryId);
    const markdown = formatMinuteMarkdown({
      id: editing?.id ?? 'draft',
      workspaceId: editing?.workspaceId ?? '',
      customerId,
      customerName: customer?.name,
      itineraryId: itineraryId || null,
      itineraryTitle: linked?.title,
      title: title.trim() || '会议纪要',
      metAt,
      location: location.trim(),
      attendees: parseAttendeesInput(attendeesText),
      summary: summary.trim(),
      customerNeeds: customerNeeds.trim(),
      commercialSignals: commercialSignals.trim(),
      actionItems,
      nextFollowUpAt: nextFollowUpAt || null,
      syncedCrmEventId: editing?.syncedCrmEventId ?? null,
      createdBy: editing?.createdBy ?? '',
      createdByName: editing?.createdByName ?? defaultOwner,
      createdAt: editing?.createdAt ?? metAt,
      updatedAt: editing?.updatedAt ?? metAt,
    });
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('当前浏览器不允许写入剪贴板');
    }
  }

  async function handleSubmit() {
    if (saving) return;
    if (!customerId) {
      setError('请先绑定客户');
      return;
    }
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('请填写会议纪要标题');
      return;
    }
    const metAt = fromDatetimeLocalValue(metAtLocal);
    if (!metAt) {
      setError('请选择会面时间');
      return;
    }
    const finalActions = newActionText.trim()
      ? [
          ...actionItems,
          {
            id: `act-${uid()}`,
            text: newActionText.trim(),
            owner: newActionOwner.trim(),
            dueDate: newActionDue || null,
            done: false,
          },
        ]
      : actionItems;

    setSaving(true);
    setError('');
    try {
      if (editing) {
        const res = await updateMeetingMinute(editing.id, {
          // The server refuses the save if someone updated the minute since it was opened.
          expectedUpdatedAt: editing.updatedAt,
          customerId,
          itineraryId: itineraryId || null,
          title: trimmedTitle,
          metAt,
          location: location.trim(),
          attendees: parseAttendeesInput(attendeesText),
          summary: summary.trim(),
          customerNeeds: customerNeeds.trim(),
          commercialSignals: commercialSignals.trim(),
          // Action items nobody touched here are left as they are, including ticks made elsewhere.
          ...(sameActionItems(finalActions, editing.actionItems) ? {} : { actionItems: finalActions }),
          nextFollowUpAt: nextFollowUpAt || null,
        });
        onSaved(res.item);
      } else {
        const payload: MeetingMinuteWriteInput = {
          customerId,
          itineraryId: itineraryId || null,
          title: trimmedTitle,
          metAt,
          location: location.trim(),
          attendees: parseAttendeesInput(attendeesText),
          summary: summary.trim(),
          customerNeeds: customerNeeds.trim(),
          commercialSignals: commercialSignals.trim(),
          actionItems: finalActions,
          nextFollowUpAt: nextFollowUpAt || null,
          syncToCrm,
        };
        const res = await createMeetingMinute(payload);
        onSaved(res.item, res.syncedEventId, res.syncSkipped);
      }
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={editing ? '编辑会议纪要' : '新建线下会议纪要'} wide onClose={onClose} closeDisabled={saving}>
      <form
        className="itin-modal-form"
        onKeyDown={preventImeSubmit}
        onSubmit={e => {
          e.preventDefault();
          void handleSubmit();
        }}
      >
        <div className="itin-form-grid">
          <div className="itin-span-2">
            <CustomerPicker
              customers={customers}
              value={customerId}
              onChange={handleCustomerChange}
              required
              disabled={Boolean(lockedCustomerId)}
            />
          </div>

          <label className="form-field itin-span-2">
            <span>纪要标题 <b className="required">*</b></span>
            <input
              maxLength={200}
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="例如：胡志明现场洽谈 550W 组件采购"
              aria-required="true"
            />
          </label>

          <label className="form-field">
            <span>会面时间 <b className="required">*</b></span>
            <input
              type="datetime-local"
              value={metAtLocal}
              onChange={e => setMetAtLocal(e.target.value)}
              aria-required="true"
            />
          </label>

          <label className="form-field">
            <span>关联行程</span>
            <select value={itineraryId} onChange={e => setItineraryId(e.target.value)}>
              <option value="">不关联行程</option>
              {customerItineraries.map(item => (
                <option key={item.id} value={item.id}>
                  {formatDateTimeLabel(item.startAt)} · {item.title}
                </option>
              ))}
            </select>
          </label>

          <label className="form-field">
            <span>会面地点</span>
            <input
              maxLength={300}
              value={location}
              onChange={e => setLocation(e.target.value)}
              placeholder="客户办公室 / 展位 / 酒店"
            />
          </label>

          <label className="form-field">
            <span>下次跟进日期</span>
            <input
              type="date"
              value={nextFollowUpAt}
              onChange={e => setNextFollowUpAt(e.target.value)}
            />
          </label>

          <label className="form-field itin-span-2">
            <span>参与人（我方与客户方）</span>
            <input
              maxLength={400}
              value={attendeesText}
              onChange={e => setAttendeesText(e.target.value)}
              placeholder="用顿号或逗号分隔，如：李明、阮总监"
            />
          </label>

          <label className="form-field itin-span-2">
            <span>会谈摘要</span>
            <textarea
              className="paste-area"
              rows={3}
              maxLength={16000}
              value={summary}
              onChange={e => setSummary(e.target.value)}
              placeholder="现场沟通结论、核心共识与关键背景"
            />
          </label>

          <label className="form-field itin-span-2">
            <span>客户需求与痛点 / 规格要求</span>
            <textarea
              className="paste-area"
              rows={2}
              maxLength={8000}
              value={customerNeeds}
              onChange={e => setCustomerNeeds(e.target.value)}
              placeholder="型号功率、认证标准、包装定制、质保与交期要求"
            />
          </label>

          <label className="form-field itin-span-2">
            <span>商务信号（预算 / 报价 / 样品 / 采购节奏）</span>
            <textarea
              className="paste-area"
              rows={2}
              maxLength={8000}
              value={commercialSignals}
              onChange={e => setCommercialSignals(e.target.value)}
              placeholder="目标单价、首批柜量、付款方式、下单窗口"
            />
          </label>

          <div className="itin-action-editor itin-span-2">
            <span className="itin-field-label">后续行动项</span>
            {actionItems.length > 0 && (
              <ul className="itin-action-draft-list">
                {actionItems.map(item => (
                  <li key={item.id} className="itin-action-draft-row">
                    <input
                      type="checkbox"
                      checked={item.done}
                      aria-label={`标记完成：${item.text}`}
                      onChange={e => setActionItems(prev => prev.map(entry => (
                        entry.id === item.id ? {...entry, done: e.target.checked} : entry
                      )))}
                    />
                    <span className={item.done ? 'is-done' : ''}>{item.text}</span>
                    {item.owner && <small>{item.owner}</small>}
                    {item.dueDate && <small className="itin-tabular">{item.dueDate}</small>}
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`删除待办：${item.text}`}
                      onClick={() => setActionItems(prev => prev.filter(entry => entry.id !== item.id))}
                    >
                      <Trash size={14} aria-hidden="true"/>
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <div className="itin-action-add-row">
              <input
                type="text"
                maxLength={500}
                value={newActionText}
                onChange={e => setNewActionText(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    addActionItem();
                  }
                }}
                placeholder="输入行动项，按回车或点右侧添加"
                aria-label="新增行动项内容"
              />
              <input
                type="text"
                maxLength={120}
                value={newActionOwner}
                onChange={e => setNewActionOwner(e.target.value)}
                placeholder="负责人"
                aria-label="行动项负责人"
              />
              <input
                type="date"
                value={newActionDue}
                onChange={e => setNewActionDue(e.target.value)}
                aria-label="行动项截止日期"
              />
              <Btn quiet onClick={addActionItem} disabled={!newActionText.trim()}>
                <Plus size={14} aria-hidden="true"/>添加
              </Btn>
            </div>
          </div>

          {!editing && (
            <label className="itin-sync-check itin-span-2">
              <input
                type="checkbox"
                checked={syncToCrm}
                onChange={e => setSyncToCrm(e.target.checked)}
              />
              <span>保存后同步回客户跟进记录</span>
            </label>
          )}
        </div>

        {error && <p className="inline-error" role="alert">{error}</p>}

        <div className="modal-actions itin-modal-actions-split">
          <Btn quiet onClick={() => void copyDraftMarkdown()}>
            {copied ? <Check size={14} aria-hidden="true"/> : <Copy size={14} aria-hidden="true"/>}
            {copied ? '已复制 Markdown' : '复制 Markdown'}
          </Btn>
          <div className="row-actions">
            <Btn quiet disabled={saving} onClick={onClose}>取消</Btn>
            <Btn primary type="submit" disabled={saving}>
              {saving ? '保存中…' : editing ? '保存修改' : '保存纪要'}
            </Btn>
          </div>
        </div>
      </form>
    </Modal>
  );
}
