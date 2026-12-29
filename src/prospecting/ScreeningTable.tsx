import {useEffect, useMemo, useRef, useState} from 'react';
import {canDraftProspect, filterProspectLeads} from '../prospect-rules';
import type {LeadSummary, ProspectLeadFilters} from '../prospect-types';
import {useCompany} from '../shared/current-company';
import {prospectingClient} from '../shared/prospecting-client';
import {Btn, Select} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  DOSSIER_STATUS_META, SCREENING_STATUS_LABELS, dossierStatusLabel, dossierStatusTone,
  summarizeGeneration, type GenerationSummary,
} from './dossier-state';
import {SOURCE_MODE_OPTIONS, sourceModeLabel} from './prospecting-state';

export function ScreeningTable({leads,activeId,initialFailures,onOpen,onReload,onReady,loading}: {
  leads: LeadSummary[];
  activeId: string | null;
  initialFailures: GenerationSummary['failed'];
  onOpen: (id:string) => void;
  onReload: () => void;
  onReady: (summary:GenerationSummary) => void;
  loading: boolean;
}) {
  const {company} = useCompany();
  const [filters,setFilters] = useState<ProspectLeadFilters>({});
  const [failures,setFailures] = useState(initialFailures);
  const [selected,setSelected] = useState(() => new Set(initialFailures.map(f => f.leadId)));
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const alive = useRef(true);
  const selectAll = useRef<HTMLInputElement>(null);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  },[]);

  const countries = useMemo(() => [...new Set(leads.map(l => l.country ?? '').filter(Boolean))].sort(),[leads]);
  const visible = useMemo(() => filterProspectLeads(leads,filters),[leads,filters]);
  const eligible = visible.filter(canDraftProspect);
  const checked = eligible.filter(l => selected.has(l.id));
  const all = !!eligible.length && checked.length === Math.min(100,eligible.length);
  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = !!checked.length && !all;
  },[checked.length,all]);

  function filter(patch: ProspectLeadFilters) {
    setFilters(patch);
    setSelected(new Set());
    setError('');
  }

  async function generate() {
    if (busy || !checked.length || checked.length > 100) return;
    setBusy(true);
    setError('');
    try {
      const result = await prospectingClient.batchGenerateOutreachDrafts({
        leadIds:checked.map(l => l.id),currentCompanyId:company.id,senderCompanyId:company.id,
      });
      if (!alive.current) return;
      const summary = summarizeGeneration(result,checked);
      if (summary.firstLeadId) onReady(summary);
      else {
        setFailures(summary.failed);
        setError('本次未生成开发信，请核对后重试');
      }
    } catch (err) {
      if (alive.current) setError(readableError(err instanceof Error ? err.message : '', '草稿生成失败，已保留所选客户，请重试'));
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  return (
    <section className="prospecting-dossier-queue" aria-label="客户筛选">
      <fieldset className="prospecting-screen-filters" disabled={busy}>
        <Select label="国家或地区" value={filters.country ?? ''} onChange={country => filter({...filters,country})}>
          <option value="">全部地区</option>
          {countries.map(country => <option key={country}>{country}</option>)}
        </Select>
        <Select label="来源" value={filters.source ?? ''}
          onChange={source => filter({...filters,source:SOURCE_MODE_OPTIONS.find(o => o.id === source)?.id})}>
          <option value="">全部来源</option>
          {SOURCE_MODE_OPTIONS.map(o => <option key={o.id} value={o.id}>{o.shortLabel}</option>)}
        </Select>
        <Select label="邮箱" value={filters.hasEmail?.toString() ?? ''}
          onChange={value => filter({...filters,hasEmail:value ? value === 'true' : undefined})}>
          <option value="">全部客户</option><option value="true">有邮箱</option><option value="false">无有效邮箱</option>
        </Select>
        <Select label="产品匹配度" value={filters.productFit ?? ''}
          onChange={value => filter({...filters,productFit:Object.values(DOSSIER_STATUS_META).find(m => m.status === value)?.status})}>
          <option value="">全部匹配度</option>
          {Object.values(DOSSIER_STATUS_META).map(m => <option key={m.status} value={m.status}>{m.label}</option>)}
        </Select>
        <Select label="发信状态" value={filters.outreachStatus ?? ''}
          onChange={status => filter({...filters,outreachStatus:(status || undefined) as ProspectLeadFilters['outreachStatus']})}>
          <option value="">全部状态</option>
          {Object.entries(SCREENING_STATUS_LABELS).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
        </Select>
        <Btn quiet onClick={() => filter({})}>重置</Btn>
      </fieldset>
      <div className="prospecting-batch-strip">
        <div className="prospecting-queue-head-ops">
          <span className="prospecting-num" role="status">筛出 {visible.length} 家 · 已选 {checked.length} 家</span>
          <Btn quiet className="prospecting-sm-btn" disabled={busy || loading} onClick={onReload}>刷新</Btn>
        </div>
        <Btn primary disabled={!checked.length || busy || loading} onClick={() => void generate()}>
          {busy ? `正在生成 ${checked.length} 封草稿…` : '一键生成对应开发信'}
        </Btn>
      </div>
      {eligible.length > 100 && <div className="prospecting-banner is-info">一次最多选择 100 家，全选勾选前 100 家。</div>}
      {error && <div role="alert" className="prospecting-banner is-danger">{error}</div>}
      {!!failures.length && <details className="prospecting-failed-drafts" open>
        <summary>未生成的客户（{failures.length}）</summary>
        {failures.map(f => <p key={f.leadId}>{f.name} · {readableError(f.reason,'请重试')}</p>)}
      </details>}
      <div className="prospecting-table-wrap">
        <table className="prospecting-table prospecting-screen-table">
          <thead><tr>
            <th><input ref={selectAll} type="checkbox" aria-label="全选当前可生成的客户"
              disabled={busy || !eligible.length} checked={all}
              onChange={e => setSelected(new Set(e.target.checked ? eligible.slice(0,100).map(l => l.id) : []))}/></th>
            <th>客户</th><th>国家或地区</th><th>来源</th><th>产品匹配度</th><th>发信状态</th>
          </tr></thead>
          <tbody>{visible.map(lead => {
            const allowed = canDraftProspect(lead);
            const fit = lead.dimensions.product_fit;
            const picked = allowed && selected.has(lead.id);
            return (
              <tr key={lead.id} className={activeId === lead.id || picked ? 'is-selected' : undefined}>
                <td><input type="checkbox" aria-label={`选择 ${lead.companyName}`} checked={picked}
                  disabled={busy || !allowed || (!picked && checked.length >= 100)}
                  onChange={() => {
                    const next = new Set(checked.map(l => l.id));
                    if (picked) next.delete(lead.id); else next.add(lead.id);
                    setSelected(next);
                  }}/></td>
                <td><div className="prospecting-cell-company">
                  <button type="button" className="prospecting-link-btn" disabled={busy}
                    aria-expanded={activeId === lead.id} onClick={() => onOpen(lead.id)}>{lead.companyName}</button>
                  <span className="prospecting-cell-sub">{lead.email || lead.domain || '暂无邮箱'}</span>
                  {lead.linkedCrmCustomerId && <span className="prospecting-cell-sub">已转入 CRM</span>}
                </div></td>
                <td>{lead.country || '—'}</td>
                <td>{lead.sourceTypes?.map(sourceModeLabel).join('、') || '—'}</td>
                <td><span className={`prospecting-chip is-${dossierStatusTone(fit)}`}>{dossierStatusLabel(fit)}</span></td>
                <td>{SCREENING_STATUS_LABELS[lead.outreachStatus ?? 'none']}
                  {lead.dnc && <span className="prospecting-chip is-danger">禁联</span>}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      {!visible.length && <div className="prospecting-state-box">没有符合条件的客户，请调整筛选条件。</div>}
    </section>
  );
}
