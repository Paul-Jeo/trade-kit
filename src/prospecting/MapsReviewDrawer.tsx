import {useEffect, useRef, useState, type FormEvent} from 'react';
import {ArrowSquareOut, MapPin, X} from '@phosphor-icons/react';
import {mapsSearch, officialMapsUrl} from '../prospect-rules';
import type {MapsEntry, MapsReviewInput, ProspectBatch, ProspectHit} from '../prospect-types';
import {prospectingClient} from '../shared/prospecting-client';
import {Btn, IconBtn, isImeComposing, preventImeSubmit} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  formatShortTimestamp,
  getMapsResultOptions,
  mapsDrawerPolicyText,
  mapsReviewResultLabel,
  validateMapsEntryDraft,
  validateMapsReviewDraft,
  type MapsEntryDraft,
} from './prospecting-state';

export type MapsDrawerTarget =
  | {mode: 'add'}
  | {mode: 'review'; hit: ProspectHit};

function initialMapsUrl(batch: ProspectBatch, target: MapsDrawerTarget): string {
  if (target.mode === 'review') {
    if (target.hit.mapsUrl && officialMapsUrl(target.hit.mapsUrl)) return target.hit.mapsUrl;
    if (target.hit.companyName.trim()) return mapsSearch(target.hit.companyName);
  }
  if (batch.mapsUrl && officialMapsUrl(batch.mapsUrl)) return batch.mapsUrl;
  return mapsSearch(batch.query || 'supplier');
}

export function MapsReviewDrawer({
  batch,
  target,
  onClose,
  onBatchUpdated,
}: {
  batch: ProspectBatch;
  target: MapsDrawerTarget;
  onClose: () => void;
  onBatchUpdated: (next: ProspectBatch, message: string) => void;
}) {
  const defaultUrl = initialMapsUrl(batch, target);
  const [draft, setDraft] = useState<MapsEntryDraft>(() => ({
    companyName: target.mode === 'review' ? target.hit.companyName : '',
    domain: target.mode === 'review' ? (target.hit.domain ?? '') : '',
    email: target.mode === 'review' ? (target.hit.email ?? '') : '',
    country: target.mode === 'review' ? (target.hit.country ?? '') : '',
    url: defaultUrl,
    result: 'verified',
    note: '',
  }));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const headingRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    headingRef.current?.focus({preventScroll: true});
    return () => {
      previousFocusRef.current?.focus({preventScroll: true});
    };
  }, []);

  const targetKey = target.mode === 'review' ? `review:${target.hit.id}` : `add:${batch.id}`;
  useEffect(() => {
    const nextUrl = initialMapsUrl(batch, target);
    setDraft({
      companyName: target.mode === 'review' ? target.hit.companyName : '',
      domain: target.mode === 'review' ? (target.hit.domain ?? '') : '',
      email: target.mode === 'review' ? (target.hit.email ?? '') : '',
      country: target.mode === 'review' ? (target.hit.country ?? '') : '',
      url: nextUrl,
      result: 'verified',
      note: '',
    });
    setError('');
  }, [targetKey]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposing(event) || document.querySelector('[aria-modal="true"]')) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const resultMode = target.mode === 'review' ? 'review' : 'entry';
  const resultOptions = getMapsResultOptions(resultMode);
  const safeExternalUrl = officialMapsUrl(draft.url.trim()) ? draft.url.trim() : defaultUrl;

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    setError('');

    if (target.mode === 'add') {
      const checked = validateMapsEntryDraft(draft);
      if (!checked.ok) {
        setError(checked.error);
        return;
      }
      setSubmitting(true);
      try {
        const entry: MapsEntry = checked.entry;
        const updated = await prospectingClient.addMapsEntry(batch.id, entry);
        onBatchUpdated(updated, `已登记「${entry.companyName}」Maps 核对结论`);
        setDraft(prev => ({
          ...prev,
          companyName: '',
          domain: '',
          email: '',
          country: '',
          note: '',
        }));
      } catch (err) {
        setError(readableError(err instanceof Error ? err.message : '', '保存核对结论失败，草稿已保留，请重试'));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const checked = validateMapsReviewDraft(draft);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setSubmitting(true);
    try {
      const review: MapsReviewInput = checked.review;
      const updated = await prospectingClient.reviewMaps(batch.id, target.hit.id, review);
      onBatchUpdated(updated, `已记录「${target.hit.companyName}」的 Maps 复核备注（未改分桶）`);
      setDraft(prev => ({...prev, note: ''}));
    } catch (err) {
      setError(readableError(err instanceof Error ? err.message : '', '保存核对结论失败，草稿已保留，请重试'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <aside className="prospecting-maps-drawer" aria-label="受控 Google Maps 人工核对抽屉">
      <header className="prospecting-drawer-head">
        <div ref={headingRef} tabIndex={-1} className="prospecting-drawer-title">
          <MapPin size={15} aria-hidden="true"/>
          <span>{target.mode === 'add' ? '登记 Maps 人工核对' : 'Google Maps 人工复核'}</span>
        </div>
        <IconBtn label="关闭 Maps 核对抽屉" onClick={onClose}>
          <X size={15} aria-hidden="true"/>
        </IconBtn>
      </header>

      <form className="prospecting-drawer-body" onSubmit={handleSubmit} onKeyDown={preventImeSubmit} noValidate>
        <p className="prospecting-drawer-policy">
          {mapsDrawerPolicyText(resultMode)}
        </p>

        {target.mode === 'review' && (
          <div className="prospecting-drawer-subject">
            <strong>{target.hit.companyName}</strong>
            <span>{[target.hit.country, target.hit.domain, target.hit.email].filter(Boolean).join(' · ') || '待补充联系信息'}</span>
          </div>
        )}

        <a
          href={safeExternalUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="btn prospecting-maps-open-link"
        >
          <span>在新窗口打开官方 Maps URL</span>
          <ArrowSquareOut size={14} aria-hidden="true"/>
        </a>

        {target.mode === 'add' && (
          <>
            <label className="form-field">
              <span>企业名称<b className="required"> *</b></span>
              <input
                type="text"
                value={draft.companyName}
                onChange={e => setDraft(prev => ({...prev, companyName: e.target.value}))}
                placeholder="例如：Saigon Solar & Lighting Co."
              />
            </label>
            <div className="prospecting-drawer-row-2">
              <label className="form-field">
                <span>国家 / 地区</span>
                <input
                  type="text"
                  value={draft.country}
                  onChange={e => setDraft(prev => ({...prev, country: e.target.value}))}
                  placeholder="例如：越南"
                />
              </label>
              <label className="form-field">
                <span>官网域名</span>
                <input
                  type="text"
                  value={draft.domain}
                  onChange={e => setDraft(prev => ({...prev, domain: e.target.value}))}
                  placeholder="saigonsolar.vn"
                />
              </label>
            </div>
            <label className="form-field">
              <span>联系邮箱</span>
              <input
                type="email"
                value={draft.email}
                onChange={e => setDraft(prev => ({...prev, email: e.target.value}))}
                placeholder="sales@example.com"
              />
            </label>
          </>
        )}

        <label className="form-field">
          <span>官方 Maps 链接<b className="required"> *</b></span>
          <input
            type="url"
            value={draft.url}
            onChange={e => setDraft(prev => ({...prev, url: e.target.value}))}
            placeholder="https://www.google.com/maps/search/?api=1&query=..."
          />
        </label>

        <label className="form-field">
          <span>{target.mode === 'review' ? '复核结论（仅记备注，不改分桶）' : '核对结论'}<b className="required"> *</b></span>
          <select
            value={draft.result}
            onChange={e => setDraft(prev => ({...prev, result: e.target.value as MapsReviewInput['result']}))}
          >
            {resultOptions.map(opt => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
        </label>

        <label className="form-field">
          <span>人工核对备注<b className="required"> *</b></span>
          <textarea
            rows={3}
            value={draft.note}
            onChange={e => setDraft(prev => ({...prev, note: e.target.value}))}
            placeholder={
              target.mode === 'review'
                ? '记录门店/仓库实景或官网电话核对备注（不更改当前分桶与潜客状态）…'
                : '记录门店/仓库实景、官网电话核对结果或排除依据…'
            }
          />
        </label>

        {error && <p className="prospecting-inline-error" role="alert">{error}</p>}

        <div className="prospecting-drawer-foot">
          <Btn quiet onClick={onClose}>收起</Btn>
          <Btn type="submit" disabled={submitting}>
            {submitting ? '正在保存…' : target.mode === 'review' ? '保存复核备注' : '确认核对结果'}
          </Btn>
        </div>

        {target.mode === 'review' && target.hit.mapsReviews.length > 0 && (
          <div className="prospecting-review-history">
            <h4>历史人工核对（{target.hit.mapsReviews.length}）</h4>
            <ul>
              {target.hit.mapsReviews.map((item, idx) => (
                <li key={`${item.reviewedAt}-${idx}`}>
                  <div className="prospecting-review-history-top">
                    <span className={`prospecting-chip ${item.result === 'verified' ? 'is-ok' : item.result === 'mismatch' ? 'is-danger' : 'is-warn'}`}>
                      Maps 复核：{mapsReviewResultLabel(item.result)}
                    </span>
                    <span className="prospecting-muted-note prospecting-num">
                      {formatShortTimestamp(item.reviewedAt)}
                    </span>
                  </div>
                  <p>{item.note}</p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </form>
    </aside>
  );
}
