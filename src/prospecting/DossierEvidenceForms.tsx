import {useEffect, useRef, useState, type FormEvent} from 'react';
import type {DossierDimension, LeadDossier} from '../prospect-types';
import {prospectingClient} from '../shared/prospecting-client';
import {Btn, HelpTip, preventImeSubmit} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  DOSSIER_DIMENSION_META,
  EMPTY_EVIDENCE_DRAFT,
  EVIDENCE_SOURCE_OPTIONS,
  EVIDENCE_VERDICT_OPTIONS,
  dossierDimensionLabel,
  validateEvidenceDraft,
  type EvidenceDraft,
  type EvidenceSourceKind,
  type EvidenceVerdict,
} from './dossier-state';
import {parsePublicUrlsText} from './prospecting-state';

export function DossierRunForm({
  leadId,
  onSuccess,
  onClose,
}: {
  leadId: string;
  onSuccess: (updated: LeadDossier, message: string) => void;
  onClose: () => void;
}) {
  const [urlsText, setUrlsText] = useState('');
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (running) return;
    let urls: string[] | undefined;
    if (urlsText.trim()) {
      const parsed = parsePublicUrlsText(urlsText);
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      if (parsed.urls.length > 0) urls = parsed.urls;
    }

    setError('');
    setRunning(true);
    try {
      const updated = await prospectingClient.runDossier(leadId, urls ? {urls} : {});
      if (!mountedRef.current) return;
      setUrlsText('');
      onSuccess(
        updated,
        urls?.length
          ? `已完成公开网页核验并重算「${updated.companyName}」四维背调`
          : `已重算「${updated.companyName}」四维背调状态`,
      );
    } catch (err) {
      if (!mountedRef.current) return;
      setError(readableError(err instanceof Error ? err.message : '', '运行背调失败，输入已保留，请重试'));
    } finally {
      if (mountedRef.current) setRunning(false);
    }
  }

  return (
    <section className="prospecting-dossier-inline-form" aria-label="运行或重算企业背调">
      <form onSubmit={handleSubmit} onKeyDown={preventImeSubmit} noValidate>
        <div className="prospecting-block-head">
          <h4>运行背调 / 公开网页核验</h4>
          <HelpTip
            label="运行背调说明"
            text="留空直接执行离线重算（依据现有有效证据更新四维状态）；填写公开企业网页后将读取并补充可追溯依据，禁止地图与社媒地址。"
          />
        </div>
        <label className="form-field">
          <span>公开网页 URL（选填，每行 1 条，最多 12 条；留空则仅重算现有证据）</span>
          <textarea
            rows={2}
            value={urlsText}
            onChange={e => {
              setUrlsText(e.target.value);
              if (error) setError('');
            }}
            placeholder="https://example-buyer.com/about"
          />
        </label>
        {error && <p className="prospecting-inline-error" role="alert">{error}</p>}
        <div className="prospecting-inline-form-foot">
          <Btn quiet className="prospecting-sm-btn" onClick={onClose}>取消</Btn>
          <Btn type="submit" className="prospecting-sm-btn" disabled={running}>
            {running ? '正在运行背调…' : urlsText.trim() ? '读取网页并重算' : '执行离线重算'}
          </Btn>
        </div>
      </form>
    </section>
  );
}

export function DossierAddEvidenceForm({
  leadId,
  onSuccess,
  onClose,
}: {
  leadId: string;
  onSuccess: (updated: LeadDossier, message: string) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<EvidenceDraft>(EMPTY_EVIDENCE_DRAFT);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    const checked = validateEvidenceDraft(draft);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }

    setError('');
    setSubmitting(true);
    try {
      const updated = await prospectingClient.addEvidence(leadId, checked.input);
      if (!mountedRef.current) return;
      setDraft(prev => ({
        ...EMPTY_EVIDENCE_DRAFT,
        dimensionKey: prev.dimensionKey,
        sourceKind: prev.sourceKind,
      }));
      onSuccess(updated, `已补充「${dossierDimensionLabel(checked.input.dimensionKey)}」证据并刷新四维状态`);
    } catch (err) {
      if (!mountedRef.current) return;
      setError(readableError(err instanceof Error ? err.message : '', '补充证据失败，草稿已保留，请重试'));
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  }

  return (
    <section className="prospecting-dossier-inline-form" aria-label="手工补充溯源证据">
      <form onSubmit={handleSubmit} onKeyDown={preventImeSubmit} noValidate>
        <div className="prospecting-block-head">
          <h4>补充可追溯证据</h4>
          <span className="prospecting-muted-note">
            每条证据需包含公开来源链接与摘录，写入后实时重算对应维度与定稿资格
          </span>
        </div>

        <div className="prospecting-ev-form-grid">
          <label className="form-field">
            <span>核验维度</span>
            <select
              value={draft.dimensionKey}
              onChange={e => setDraft(prev => ({...prev, dimensionKey: e.target.value as DossierDimension}))}
            >
              {DOSSIER_DIMENSION_META.map(dim => (
                <option key={dim.key} value={dim.key}>{dim.label}</option>
              ))}
            </select>
          </label>

          <label className="form-field">
            <span>来源类型</span>
            <select
              value={draft.sourceKind}
              onChange={e => setDraft(prev => ({...prev, sourceKind: e.target.value as EvidenceSourceKind}))}
            >
              {EVIDENCE_SOURCE_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>

          <label className="form-field">
            <span>证据结论</span>
            <select
              value={draft.verdict}
              onChange={e => setDraft(prev => ({...prev, verdict: e.target.value as EvidenceVerdict}))}
            >
              {EVIDENCE_VERDICT_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>

          <label className="form-field">
            <span>行号 / 位置（选填）</span>
            <input
              type="text"
              value={draft.lineRef}
              onChange={e => setDraft(prev => ({...prev, lineRef: e.target.value}))}
              placeholder="例如：官网页脚 / 提单 L1"
            />
          </label>
        </div>

        <label className="form-field">
          <span>来源 URL<b className="required"> *</b></span>
          <input
            type="url"
            value={draft.url}
            onChange={e => {
              setDraft(prev => ({...prev, url: e.target.value}));
              if (error) setError('');
            }}
            placeholder={
              draft.sourceKind === 'maps'
                ? 'https://www.google.com/maps/search/?api=1&query=...'
                : 'https://example-buyer.com/products'
            }
          />
        </label>

        <label className="form-field">
          <span>来源摘录<b className="required"> *</b></span>
          <textarea
            rows={2}
            value={draft.excerpt}
            onChange={e => {
              setDraft(prev => ({...prev, excerpt: e.target.value}));
              if (error) setError('');
            }}
            placeholder="粘贴关键依据原文，例如工商税号、主营产品说明、提单号或联系邮箱"
          />
        </label>

        {error && <p className="prospecting-inline-error" role="alert">{error}</p>}

        <div className="prospecting-inline-form-foot">
          <Btn quiet className="prospecting-sm-btn" onClick={onClose}>取消</Btn>
          <Btn type="submit" className="prospecting-sm-btn" disabled={submitting}>
            {submitting ? '正在保存…' : '保存证据并重算'}
          </Btn>
        </div>
      </form>
    </section>
  );
}
