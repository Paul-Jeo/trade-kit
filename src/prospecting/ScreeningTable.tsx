import {useEffect, useMemo, useRef, useState} from 'react';
import {canDraftProspect, deriveLeadStage, filterProspectLeads} from '../prospect-rules';
import type {LeadSummary, ProspectLeadFilters} from '../prospect-types';
import {useCompany} from '../shared/current-company';
import {
  LinearMailIcon,
  LinearPhoneIcon,
  LinearSearchIcon,
  LinearSyncIcon,
  LinearWhatsAppIcon,
} from '../shared/LinearIcons';
import {prospectingClient} from '../shared/prospecting-client';
import {Btn, IconBtn} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  dossierStatusTone,
  summarizeGeneration,
  type GenerationSummary,
} from './dossier-state';
import {leadStageLabel, leadStageTone} from './LeadInboxSidebar';

function leadInitial(name: string): string {
  const clean = name.trim();
  if (!clean) return '?';
  return clean[0].toUpperCase();
}

export function ScreeningTable({
  leads,
  filters,
  activeId,
  initialFailures,
  onChangeFilters,
  onOpen,
  onReload,
  onReady,
  loading,
}: {
  leads: LeadSummary[];
  filters: ProspectLeadFilters;
  activeId: string | null;
  initialFailures: GenerationSummary['failed'];
  onChangeFilters: (next: ProspectLeadFilters) => void;
  onOpen: (id: string) => void;
  onReload: () => void;
  onReady: (summary: GenerationSummary) => void;
  loading: boolean;
}) {
  const {company} = useCompany();
  const [failures, setFailures] = useState(initialFailures);
  const [selected, setSelected] = useState(() => new Set(initialFailures.map(f => f.leadId)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  const selectAll = useRef<HTMLInputElement>(null);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const filterKey = JSON.stringify(filters);
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey);
  if (prevFilterKey !== filterKey) {
    setPrevFilterKey(filterKey);
    if (selected.size > 0) setSelected(new Set());
    if (error) setError('');
  }

  const visible = useMemo(() => filterProspectLeads(leads, filters), [leads, filters]);
  const eligible = useMemo(() => visible.filter(canDraftProspect), [visible]);
  const checked = useMemo(() => eligible.filter(l => selected.has(l.id)), [eligible, selected]);
  const all = !!eligible.length && checked.length === Math.min(100, eligible.length);

  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = !!checked.length && !all;
  }, [checked.length, all]);

  async function generate() {
    if (busy || !checked.length || checked.length > 100) return;
    setBusy(true);
    setError('');
    try {
      const result = await prospectingClient.batchGenerateOutreachDrafts({
        leadIds: checked.map(l => l.id),
        currentCompanyId: company.id,
        senderCompanyId: company.id,
      });
      if (!alive.current) return;
      const summary = summarizeGeneration(result, checked);
      if (summary.firstLeadId) onReady(summary);
      else {
        setFailures(summary.failed);
        setError('本次未生成开发信，请核对后重试');
      }
    } catch (err) {
      if (alive.current) setError(readableError(err instanceof Error ? err.message : '', '草稿生成失败，请重试'));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function toggleBatchIgnore(ignored: boolean) {
    if (busy || !checked.length) return;
    setBusy(true);
    setError('');
    try {
      const results = await Promise.allSettled(
        checked.map(l => prospectingClient.updateLead(l.id, {ignored})),
      );
      if (!alive.current) return;
      const failedCount = results.filter(r => r.status === 'rejected').length;
      setSelected(new Set());
      onReload();
      if (failedCount > 0) {
        setError(`批量操作完成，但有 ${failedCount} 家未更新，请重试`);
      }
    } catch (err) {
      if (alive.current) setError(readableError(err instanceof Error ? err.message : '', '批量更新失败，请重试'));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  return (
    <section className="prospecting-dossier-queue" aria-label="客户筛选">
      <div className="prospecting-cw-list-search">
        <div className="prospecting-cw-search-box">
          <LinearSearchIcon size={14}/>
          <input
            type="search"
            aria-label="搜索线索"
            disabled={busy}
            value={filters.query ?? ''}
            onChange={e => onChangeFilters({...filters, query: e.target.value || undefined})}
            placeholder="公司、域名、邮箱或电话"
          />
        </div>
        <IconBtn compact label="刷新线索" disabled={busy || loading} onClick={onReload}>
          <LinearSyncIcon size={15}/>
        </IconBtn>
      </div>

      <div className="prospecting-cw-list-bar">
        <label className="prospecting-cw-check-all">
          <input
            ref={selectAll}
            type="checkbox"
            aria-label="全选当前可生成的客户"
            disabled={busy || !eligible.length}
            checked={all}
            onChange={e => setSelected(new Set(e.target.checked ? eligible.slice(0, 100).map(l => l.id) : []))}
          />
          <span className="prospecting-num" role="status">
            {checked.length > 0 ? `已选 ${checked.length} / ${visible.length}` : `${visible.length} 条线索`}
          </span>
        </label>
        <div className="pr-row">
          {checked.length > 0 && (
            <Btn
              quiet
              className="prospecting-sm-btn"
              disabled={busy || loading}
              onClick={() => void toggleBatchIgnore(filters.stage !== 'ignored')}
            >
              {filters.stage === 'ignored' ? '批量恢复' : '批量忽略'}
            </Btn>
          )}
          <Btn
            quiet={!checked.length}
            className="prospecting-sm-btn"
            disabled={!checked.length || busy || loading}
            onClick={() => void generate()}
          >
            {busy ? '生成中…' : checked.length > 0 ? `生成开发信 (${checked.length})` : '生成开发信'}
          </Btn>
        </div>
      </div>

      {checked.length > 0 && (
        <div className="pr-wave2-inline" role="note">
          <span>跨成员分配 / 任务归档：待后续后端能力（Wave 2）</span>
        </div>
      )}

      {eligible.length > 100 && (
        <div className="prospecting-banner is-info">一次最多选择 100 家，全选勾选前 100 家。</div>
      )}
      {error && <div role="alert" className="prospecting-banner is-danger">{error}</div>}
      {!!failures.length && (
        <details className="prospecting-failed-drafts" open>
          <summary>未生成草稿（{failures.length}）</summary>
          {failures.map(f => <p key={f.leadId}>{f.name} · {readableError(f.reason, '请重试')}</p>)}
        </details>
      )}

      <div className="prospecting-cw-list-scroll">
        {visible.length === 0 ? (
          <div className="prospecting-state-box">没有符合条件的线索</div>
        ) : (
          <ul className="prospecting-cw-lead-list">
            {visible.map(lead => {
              const allowed = canDraftProspect(lead);
              const picked = allowed && selected.has(lead.id);
              const isSelected = activeId === lead.id;
              const stage = deriveLeadStage(lead);
              const fitTone = dossierStatusTone(lead.dimensions.product_fit);
              const hasEmail = Boolean(lead.email?.trim());
              const hasPhone = Boolean(lead.phone?.trim());
              const hasWhatsapp = Boolean(lead.whatsapp?.trim());

              return (
                <li
                  key={lead.id}
                  className={`prospecting-cw-lead-row${isSelected ? ' is-active' : ''}${picked ? ' is-picked' : ''}`}
                >
                  <input
                    type="checkbox"
                    className="prospecting-cw-row-check"
                    aria-label={`选择 ${lead.companyName}`}
                    checked={picked}
                    disabled={busy || !allowed || (!picked && checked.length >= 100)}
                    onChange={() => {
                      const next = new Set(checked.map(l => l.id));
                      if (picked) next.delete(lead.id);
                      else next.add(lead.id);
                      setSelected(next);
                    }}
                  />

                  <button
                    type="button"
                    className="prospecting-cw-row-btn"
                    disabled={busy}
                    aria-expanded={isSelected}
                    onClick={() => onOpen(lead.id)}
                  >
                    <span className="prospecting-cw-row-left" aria-hidden="true">
                      <span
                        className={`prospecting-cw-match-dot is-${fitTone}`}
                        title={`产品匹配：${lead.dimensions.product_fit}`}
                      />
                      <span className="prospecting-cw-avatar">
                        {leadInitial(lead.companyName)}
                      </span>
                    </span>

                    <span className="prospecting-cw-row-body">
                      <strong className="prospecting-cw-row-name">{lead.companyName}</strong>
                      <span className="prospecting-cw-row-sub">
                        {[lead.country, lead.domain || lead.contactPerson].filter(Boolean).join(' · ') || '—'}
                      </span>
                    </span>

                    <span className="prospecting-cw-row-right">
                      <span className={`prospecting-chip is-${lead.dnc ? 'danger' : leadStageTone(stage)}`}>
                        {lead.dnc ? '禁联' : leadStageLabel(stage)}
                      </span>
                      <span className="prospecting-cw-row-channels">
                        <span
                          className={`prospecting-cw-chan${hasEmail ? ' is-present' : ' is-dim'}`}
                          title={hasEmail ? lead.email : '无邮箱'}
                        >
                          <LinearMailIcon size={14}/>
                        </span>
                        <span
                          className={`prospecting-cw-chan${hasPhone ? ' is-present' : ' is-dim'}`}
                          title={hasPhone ? lead.phone : '无电话'}
                        >
                          <LinearPhoneIcon size={14}/>
                        </span>
                        <span
                          className={`prospecting-cw-chan${hasWhatsapp ? ' is-present' : ' is-dim'}`}
                          title={hasWhatsapp ? `WhatsApp ${lead.whatsapp}` : '无 WhatsApp'}
                        >
                          <LinearWhatsAppIcon size={14}/>
                        </span>
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
