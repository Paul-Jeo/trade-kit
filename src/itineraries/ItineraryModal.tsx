import {useEffect, useState} from 'react';
import {WarningCircle} from '@phosphor-icons/react';
import type {Customer} from '../domain';
import {
  ITINERARY_STATUSES,
  ITINERARY_STATUS_LABELS,
  ITINERARY_VISIT_TYPES,
  ITINERARY_VISIT_TYPE_LABELS,
  type ItineraryConflict,
  type ItineraryItem,
  type ItineraryStatus,
  type ItineraryVisitType,
  type ItineraryWriteInput,
} from '../itinerary-types';
import {createItinerary, fetchItineraryConflicts, updateItinerary} from '../shared/itinerary-client';
import {Btn, Modal, preventImeSubmit} from '../shared/ui';
import {CustomerPicker} from './CustomerPicker';
import {
  defaultSlotPair,
  formatDateTimeRange,
  fromDatetimeLocalValue,
  parseAttendeesInput,
  toDatetimeLocalValue,
} from './schedule';

export function ItineraryModal({
  customers,
  defaultOwner,
  initialCustomerId,
  editing,
  onClose,
  onSaved,
}: {
  customers: readonly Customer[];
  defaultOwner: string;
  initialCustomerId?: string;
  editing?: ItineraryItem | null;
  onClose: () => void;
  onSaved: (item: ItineraryItem, conflicts: ItineraryConflict[]) => void;
}) {
  const defaults = defaultSlotPair();
  const [customerId, setCustomerId] = useState(editing?.customerId ?? initialCustomerId ?? '');
  const [title, setTitle] = useState(editing?.title ?? '');
  const [visitType, setVisitType] = useState<ItineraryVisitType>(editing?.visitType ?? 'visit');
  const [status, setStatus] = useState<ItineraryStatus>(editing?.status ?? 'planned');
  const [startLocal, setStartLocal] = useState(editing ? toDatetimeLocalValue(editing.startAt) : defaults.startLocal);
  const [endLocal, setEndLocal] = useState(editing ? toDatetimeLocalValue(editing.endAt) : defaults.endLocal);
  const [location, setLocation] = useState(editing?.location ?? '');
  const [owner, setOwner] = useState(editing?.owner ?? defaultOwner);
  const [attendeesText, setAttendeesText] = useState(editing?.attendees.join('、') ?? '');
  const [objective, setObjective] = useState(editing?.objective ?? '');
  const [travelNotes, setTravelNotes] = useState(editing?.travelNotes ?? '');
  const [conflicts, setConflicts] = useState<ItineraryConflict[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (status === 'cancelled') {
      setConflicts([]);
      return;
    }
    const startAt = fromDatetimeLocalValue(startLocal);
    const endAt = fromDatetimeLocalValue(endLocal);
    const ownerTrimmed = owner.trim();
    if (!ownerTrimmed || !startAt || !endAt || Date.parse(endAt) <= Date.parse(startAt)) {
      setConflicts([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetchItineraryConflicts(
        {owner: ownerTrimmed, startAt, endAt, excludeId: editing?.id},
        controller.signal,
      )
        .then(res => {
          if (!controller.signal.aborted) setConflicts(res.conflicts);
        })
        .catch(() => {
          if (!controller.signal.aborted) setConflicts([]);
        });
    }, 220);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [owner, startLocal, endLocal, status, editing?.id]);

  async function handleSubmit() {
    if (saving) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError('请填写行程主题');
      return;
    }
    const startAt = fromDatetimeLocalValue(startLocal);
    const endAt = fromDatetimeLocalValue(endLocal);
    if (!startAt || !endAt) {
      setError('请选择开始与结束时间');
      return;
    }
    if (Date.parse(endAt) <= Date.parse(startAt)) {
      setError('结束时间必须晚于开始时间');
      return;
    }

    setSaving(true);
    setError('');
    const payload: ItineraryWriteInput = {
      customerId: customerId || null,
      title: trimmedTitle,
      visitType,
      status,
      startAt,
      endAt,
      location: location.trim(),
      owner: owner.trim() || defaultOwner,
      attendees: parseAttendeesInput(attendeesText),
      objective: objective.trim(),
      travelNotes: travelNotes.trim(),
    };
    try {
      // The server refuses the save if someone updated the itinerary since it was opened.
      const result = editing
        ? await updateItinerary(editing.id, { ...payload, expectedUpdatedAt: editing.updatedAt })
        : await createItinerary(payload);
      onSaved(result.item, result.conflicts);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={editing ? '编辑行程' : '新增行程'} wide onClose={onClose} closeDisabled={saving}>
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
              onChange={setCustomerId}
              disabled={Boolean(initialCustomerId && !editing)}
            />
          </div>

          <label className="form-field itin-span-2">
            <span>行程主题 <b className="required">*</b></span>
            <input
              maxLength={200}
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="例如：胡志明客户上门拜访 / 广交会展位面谈"
              aria-required="true"
            />
          </label>

          <label className="form-field">
            <span>行程类型</span>
            <select value={visitType} onChange={e => setVisitType(e.target.value as ItineraryVisitType)}>
              {ITINERARY_VISIT_TYPES.map(t => (
                <option key={t} value={t}>{ITINERARY_VISIT_TYPE_LABELS[t]}</option>
              ))}
            </select>
          </label>

          <label className="form-field">
            <span>状态</span>
            <select value={status} onChange={e => setStatus(e.target.value as ItineraryStatus)}>
              {ITINERARY_STATUSES.map(s => (
                <option key={s} value={s}>{ITINERARY_STATUS_LABELS[s]}</option>
              ))}
            </select>
          </label>

          <label className="form-field">
            <span>开始时间 <b className="required">*</b></span>
            <input
              type="datetime-local"
              value={startLocal}
              onChange={e => setStartLocal(e.target.value)}
              aria-required="true"
            />
          </label>

          <label className="form-field">
            <span>结束时间 <b className="required">*</b></span>
            <input
              type="datetime-local"
              value={endLocal}
              onChange={e => setEndLocal(e.target.value)}
              aria-required="true"
            />
          </label>

          {conflicts.length > 0 && (
            <div className="itin-conflict-banner itin-span-2" role="alert">
              <WarningCircle size={16} aria-hidden="true"/>
              <div>
                <strong>时间重叠提醒（{owner.trim()}）</strong>
                <ul>
                  {conflicts.map(c => (
                    <li key={c.id}>
                      {c.title}{c.customerName ? ` · ${c.customerName}` : ''}（<span className="itin-tabular">{formatDateTimeRange(c.startAt, c.endAt)}</span>）
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          <label className="form-field">
            <span>负责人</span>
            <input
              maxLength={120}
              value={owner}
              onChange={e => setOwner(e.target.value)}
              placeholder="内部负责人"
            />
          </label>

          <label className="form-field">
            <span>地点 / 城市 / 场馆</span>
            <input
              maxLength={300}
              value={location}
              onChange={e => setLocation(e.target.value)}
              placeholder="城市、客户公司或展馆位置"
            />
          </label>

          <label className="form-field itin-span-2">
            <span>参与人</span>
            <input
              maxLength={400}
              value={attendeesText}
              onChange={e => setAttendeesText(e.target.value)}
              placeholder="用顿号或逗号分隔，如：张经理、阮总"
            />
          </label>

          <label className="form-field itin-span-2">
            <span>拜访目标与准备清单</span>
            <textarea
              className="paste-area"
              rows={2}
              maxLength={4000}
              value={objective}
              onChange={e => setObjective(e.target.value)}
              placeholder="待带样品、报价方案、核心确认项"
            />
          </label>

          <label className="form-field itin-span-2">
            <span>交通与住宿备注</span>
            <textarea
              className="paste-area"
              rows={2}
              maxLength={4000}
              value={travelNotes}
              onChange={e => setTravelNotes(e.target.value)}
              placeholder="航班/高铁车次、酒店、接送安排"
            />
          </label>
        </div>

        {error && <p className="inline-error" role="alert">{error}</p>}

        <div className="modal-actions">
          <Btn quiet disabled={saving} onClick={onClose}>取消</Btn>
          <Btn primary type="submit" disabled={saving}>
            {saving ? '保存中…' : editing ? '保存修改' : '创建行程'}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}
