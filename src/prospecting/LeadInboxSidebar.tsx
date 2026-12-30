import {deriveLeadStage} from '../prospect-rules';
import type {LeadSummary, ProspectLeadFilters, ProspectLeadStage} from '../prospect-types';
import {LinearMailIcon, LinearPhoneIcon, LinearPlusIcon} from '../shared/LinearIcons';
import {Btn} from '../shared/ui';
import {DOSSIER_STATUS_META, SCREENING_STATUS_LABELS} from './dossier-state';
import {SOURCE_MODE_OPTIONS} from './prospecting-state';

export type LeadStageFilter = 'all' | ProspectLeadStage;

export const LEAD_STAGE_BUCKETS: readonly {
  id: LeadStageFilter;
  label: string;
}[] = [
  {id: 'all', label: '全部线索'},
  {id: 'pending_review', label: '待核实'},
  {id: 'contacted', label: '已联系'},
  {id: 'replied', label: '已回信'},
  {id: 'converted', label: '已建档'},
  {id: 'ignored', label: '已忽略'},
];

export function leadStageLabel(stage: ProspectLeadStage): string {
  return LEAD_STAGE_BUCKETS.find(item => item.id === stage)?.label ?? '待核实';
}

export function leadStageTone(stage: ProspectLeadStage): 'ok' | 'info' | 'warn' | 'muted' {
  if (stage === 'replied' || stage === 'converted') return 'ok';
  if (stage === 'contacted') return 'info';
  if (stage === 'pending_review') return 'warn';
  return 'muted';
}

function stageDotTone(id: LeadStageFilter): 'ok' | 'info' | 'warn' | 'muted' {
  if (id === 'replied' || id === 'converted') return 'ok';
  if (id === 'contacted') return 'info';
  if (id === 'pending_review') return 'warn';
  return 'muted';
}

export function countLeadsByStage(leads: readonly LeadSummary[]): Record<LeadStageFilter, number> {
  const counts: Record<LeadStageFilter, number> = {
    all: 0,
    pending_review: 0,
    contacted: 0,
    replied: 0,
    converted: 0,
    ignored: 0,
  };
  for (const lead of leads) {
    if (lead.status !== 'active') continue;
    const stage = deriveLeadStage(lead);
    counts[stage]++;
    counts.all++;
  }
  return counts;
}

export function LeadInboxSidebar({
  leads,
  filters,
  countries,
  disabled,
  onChangeFilters,
  onDiscover,
}: {
  leads: readonly LeadSummary[];
  filters: ProspectLeadFilters;
  countries: readonly string[];
  disabled?: boolean;
  onChangeFilters: (next: ProspectLeadFilters) => void;
  onDiscover: () => void;
}) {
  const counts = countLeadsByStage(leads);
  const activeStage: LeadStageFilter = filters.stage ?? 'all';
  const hasSecondaryFilter = Boolean(
    filters.country || filters.source || filters.hasEmail !== undefined ||
    filters.hasPhone !== undefined || filters.productFit || filters.outreachStatus,
  );

  return (
    <aside className="prospecting-cw-sidebar" aria-label="线索分组与筛选">
      <div className="prospecting-cw-sidebar-top">
        <Btn className="prospecting-cw-discover-btn" onClick={onDiscover}>
          <LinearPlusIcon size={14}/>
          发现新客户
        </Btn>
      </div>

      <nav className="prospecting-cw-stage-nav" aria-label="线索状态分组">
        {LEAD_STAGE_BUCKETS.map(bucket => {
          const active = activeStage === bucket.id;
          return (
            <button
              key={bucket.id}
              type="button"
              disabled={disabled}
              className={`prospecting-cw-stage-item${active ? ' is-active' : ''}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => onChangeFilters({...filters, stage: bucket.id === 'all' ? undefined : bucket.id})}
            >
              <span className="prospecting-cw-stage-label">
                {bucket.id !== 'all' && (
                  <span className={`prospecting-dot is-${stageDotTone(bucket.id)}`} aria-hidden="true"/>
                )}
                <span>{bucket.label}</span>
              </span>
              <span className="prospecting-cw-stage-count prospecting-num">{counts[bucket.id]}</span>
            </button>
          );
        })}
      </nav>

      <div className="prospecting-cw-filters">
        <div className="prospecting-cw-filter-head">
          <span>筛选</span>
          {hasSecondaryFilter && (
            <button
              type="button"
              className="prospecting-link-btn"
              disabled={disabled}
              onClick={() => onChangeFilters({stage: filters.stage, query: filters.query})}
            >
              重置
            </button>
          )}
        </div>

        <div className="prospecting-cw-quick-toggles">
          <button
            type="button"
            disabled={disabled}
            aria-pressed={filters.hasEmail === true}
            className={`prospecting-cw-toggle-btn${filters.hasEmail === true ? ' is-active' : ''}`}
            onClick={() => onChangeFilters({...filters, hasEmail: filters.hasEmail === true ? undefined : true})}
          >
            <LinearMailIcon size={13}/>
            有邮箱
          </button>
          <button
            type="button"
            disabled={disabled}
            aria-pressed={filters.hasPhone === true}
            className={`prospecting-cw-toggle-btn${filters.hasPhone === true ? ' is-active' : ''}`}
            onClick={() => onChangeFilters({...filters, hasPhone: filters.hasPhone === true ? undefined : true})}
          >
            <LinearPhoneIcon size={13}/>
            有电话
          </button>
        </div>

        <label className="prospecting-cw-select-field">
          <span>国家 / 地区</span>
          <select
            aria-label="国家或地区"
            disabled={disabled}
            value={filters.country ?? ''}
            onChange={e => onChangeFilters({...filters, country: e.target.value || undefined})}
          >
            <option value="">全部地区</option>
            {countries.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>

        <label className="prospecting-cw-select-field">
          <span>来源</span>
          <select
            aria-label="来源"
            disabled={disabled}
            value={filters.source ?? ''}
            onChange={e => onChangeFilters({
              ...filters,
              source: SOURCE_MODE_OPTIONS.find(o => o.id === e.target.value)?.id,
            })}
          >
            <option value="">全部来源</option>
            {SOURCE_MODE_OPTIONS.map(o => <option key={o.id} value={o.id}>{o.shortLabel}</option>)}
          </select>
        </label>

        <label className="prospecting-cw-select-field">
          <span>产品匹配</span>
          <select
            aria-label="产品匹配度"
            disabled={disabled}
            value={filters.productFit ?? ''}
            onChange={e => onChangeFilters({
              ...filters,
              productFit: Object.values(DOSSIER_STATUS_META).find(m => m.status === e.target.value)?.status,
            })}
          >
            <option value="">全部</option>
            {Object.values(DOSSIER_STATUS_META).map(m => <option key={m.status} value={m.status}>{m.label}</option>)}
          </select>
        </label>

        <label className="prospecting-cw-select-field">
          <span>发信状态</span>
          <select
            aria-label="发信状态"
            disabled={disabled}
            value={filters.outreachStatus ?? ''}
            onChange={e => onChangeFilters({
              ...filters,
              outreachStatus: (e.target.value || undefined) as ProspectLeadFilters['outreachStatus'],
            })}
          >
            <option value="">全部</option>
            {Object.entries(SCREENING_STATUS_LABELS).map(([k, label]) => (
              <option key={k} value={k}>{label}</option>
            ))}
          </select>
        </label>
      </div>
    </aside>
  );
}
