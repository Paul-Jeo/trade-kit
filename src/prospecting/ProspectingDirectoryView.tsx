import {useEffect, useMemo, useRef, useState} from 'react';
import type {
  FollowupQueue,
  LeadSummary,
  ProspectContact,
  ProspectContactLog,
  ProspectOutreachDraft,
  ProspectSource,
} from '../prospect-types';
import {
  contactLogKindMeta,
  followupStepLabel,
  formatShanghaiDateTime,
} from './followups-state';
import {
  LinearBoxIcon,
  LinearChevronLeftIcon,
  LinearChevronRightIcon,
  LinearFilterIcon,
  LinearPinIcon,
  LinearSearchIcon,
  LinearSyncIcon,
} from './ProspectingIcons';
import {
  PROSPECTING_VIEW_LABELS,
  buildAddressMapsUrl,
  classifyFollowupUrgency,
  effectiveLeadContacts,
  isDraftPendingApproval,
  isLeadContacted,
  isLeadQualified,
  leadNeedsVerification,
  leadStatusPill,
  matchesLeadSearch,
  openProspectMapsUrl,
  primaryOperatingAddress,
} from './prospecting-b1-state';
import {sourceModeLabel} from './prospecting-state';

export type DirectoryViewId = 'all' | 'contacts' | 'draft' | 'due' | 'logs' | 'feedback' | 'crm' | 'dnc';

interface ContactRowEntry {
  kind: 'contact';
  lead: LeadSummary;
  contact: ProspectContact;
  index: number;
}

interface FollowupRowEntry {
  kind: 'followup';
  item: FollowupQueue['followups'][number];
  urgency: 'overdue' | 'today' | 'upcoming';
}

interface LogRowEntry {
  kind: 'log';
  log: ProspectContactLog;
  lead: LeadSummary | null;
  category: 'sent' | 'reply' | 'bounce' | 'refused' | 'other';
}

interface LeadRowEntry {
  kind: 'lead';
  lead: LeadSummary;
  draft: ProspectOutreachDraft | null;
}

type DirectoryEntry = ContactRowEntry | FollowupRowEntry | LogRowEntry | LeadRowEntry;

export function ProspectingDirectoryView({
  view,
  leads,
  drafts,
  followups,
  logs,
  initialFilter,
  sourceFilter,
  syncingReplies,
  onClearSourceFilter,
  onInspectLead,
  onOpenDraftDrawer,
  onOpenFollowupDrawer,
  onSyncReplies,
  onNotify,
}: {
  view: DirectoryViewId;
  leads: readonly LeadSummary[];
  drafts: readonly ProspectOutreachDraft[];
  followups: readonly FollowupQueue['followups'][number][];
  logs: readonly ProspectContactLog[];
  initialFilter?: string;
  sourceFilter: ProspectSource | null;
  syncingReplies: boolean;
  onClearSourceFilter: () => void;
  onInspectLead: (leadId: string) => void;
  onOpenDraftDrawer: (leadId: string) => void;
  onOpenFollowupDrawer: (leadId: string) => void;
  onSyncReplies: () => void;
  onNotify: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}) {
  const [chipFilter, setChipFilter] = useState(initialFilter || 'any');
  const [searchInput, setSearchInput] = useState('');
  const [committedQuery, setCommittedQuery] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [countryFilter, setCountryFilter] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(10);
  const composingRef = useRef(false);

  useEffect(() => {
    setChipFilter(initialFilter || 'any');
    setPage(0);
  }, [view, initialFilter]);

  const leadById = useMemo(() => {
    const map = new Map<string, LeadSummary>();
    for (const l of leads) map.set(l.id, l);
    return map;
  }, [leads]);

  const draftByLead = useMemo(() => {
    const map = new Map<string, ProspectOutreachDraft>();
    for (const d of drafts) map.set(d.leadId, d);
    return map;
  }, [drafts]);

  const logsByLead = useMemo(() => {
    const map = new Map<string, ProspectContactLog[]>();
    for (const l of logs) {
      const list = map.get(l.leadId) ?? [];
      list.push(l);
      map.set(l.leadId, list);
    }
    return map;
  }, [logs]);

  const countries = useMemo(
    () => [...new Set(leads.map(l => l.country?.trim()).filter(Boolean) as string[])].sort(),
    [leads],
  );

  const filteredLeads = useMemo(() => {
    return leads.filter(lead => {
      if (countryFilter && (lead.country ?? '') !== countryFilter) return false;
      if (sourceFilter && !lead.sourceTypes?.includes(sourceFilter)) return false;
      return matchesLeadSearch(lead, committedQuery);
    });
  }, [leads, countryFilter, sourceFilter, committedQuery]);

  const {allEntries, chipDefs, singleLabel} = useMemo<{
    allEntries: DirectoryEntry[];
    chipDefs: {id: string; label: string}[];
    singleLabel: string;
  }>(() => {
    if (view === 'all') {
      const entries: LeadRowEntry[] = filteredLeads.map(lead => ({
        kind: 'lead',
        lead,
        draft: draftByLead.get(lead.id) ?? null,
      }));
      return {
        allEntries: entries,
        chipDefs: [
          {id: 'any', label: '全部'},
          {id: 'check', label: '待核验'},
          {id: 'checked', label: '背调通过'},
          {id: 'sent', label: '已联系'},
        ],
        singleLabel: '',
      };
    }

    if (view === 'contacts') {
      const entries: ContactRowEntry[] = filteredLeads.flatMap(lead =>
        effectiveLeadContacts(lead).map((contact, index) => ({
          kind: 'contact',
          lead,
          contact,
          index,
        })),
      );
      return {
        allEntries: entries,
        chipDefs: [
          {id: 'any', label: '全部'},
          {id: 'primary', label: '主要联系人'},
          {id: 'without', label: '缺邮箱'},
        ],
        singleLabel: '',
      };
    }

    if (view === 'due') {
      const allowedIds = new Set(filteredLeads.map(l => l.id));
      const active = followups
        .filter(item => item.status === 'scheduled' && !item.stopped && allowedIds.has(item.leadId))
        .map(item => ({
          kind: 'followup' as const,
          item,
          urgency: classifyFollowupUrgency(item.dueAt),
        }))
        .sort((a, b) => Date.parse(a.item.dueAt) - Date.parse(b.item.dueAt));
      return {
        allEntries: active,
        chipDefs: [
          {id: 'any', label: '全部'},
          {id: 'over', label: '已逾期'},
          {id: 'today', label: '今天到期'},
          {id: 'soon', label: '之后'},
        ],
        singleLabel: '',
      };
    }

    if (view === 'logs' || view === 'feedback') {
      const allowedIds = new Set(filteredLeads.map(l => l.id));
      const mapped: LogRowEntry[] = logs
        .filter(log => {
          const lead = leadById.get(log.leadId);
          if (lead && !allowedIds.has(lead.id)) return false;
          if (!lead && committedQuery.trim()) {
            return `${log.contactEmail} ${log.note ?? ''}`.toLowerCase().includes(committedQuery.trim().toLowerCase());
          }
          return true;
        })
        .map(log => {
          const category: LogRowEntry['category'] =
            log.eventKind === 'replied'
              ? 'reply'
              : log.eventKind === 'bounced'
                ? 'bounce'
                : log.eventKind === 'unsubscribed' || log.eventKind === 'refused'
                  ? 'refused'
                  : log.eventKind === 'auto_sent' || log.eventKind === 'manual_first_touch'
                    ? 'sent'
                    : 'other';
          return {kind: 'log' as const, log, lead: leadById.get(log.leadId) ?? null, category};
        })
        .sort((a, b) => b.log.occurredAt.localeCompare(a.log.occurredAt));

      if (view === 'feedback') {
        const fb = mapped.filter(item => ['reply', 'bounce', 'refused'].includes(item.category));
        return {
          allEntries: fb,
          chipDefs: [
            {id: 'any', label: '全部'},
            {id: 'reply', label: '客户回复'},
            {id: 'bounce', label: '退信'},
            {id: 'refused', label: '拒绝 / 禁联'},
          ],
          singleLabel: '',
        };
      }
      return {
        allEntries: mapped,
        chipDefs: [
          {id: 'any', label: '全部'},
          {id: 'sent', label: '首封联系'},
          {id: 'reply', label: '客户回复'},
          {id: 'bounce', label: '退信'},
        ],
        singleLabel: '',
      };
    }

    if (view === 'draft') {
      const pendingLeads: LeadRowEntry[] = filteredLeads
        .filter(lead => {
          const draft = draftByLead.get(lead.id);
          if (draft) return isDraftPendingApproval(draft) || draft.status === 'sending' || Boolean(draft.pendingSendOpId);
          return !lead.dnc && !isLeadContacted(lead, null) && isLeadQualified(lead);
        })
        .map(lead => ({kind: 'lead', lead, draft: draftByLead.get(lead.id) ?? null}));
      return {
        allEntries: pendingLeads,
        chipDefs: [],
        singleLabel: `共 ${pendingLeads.length} 封待审草稿（均需人工确认，不会自动外发邮件）`,
      };
    }

    if (view === 'crm') {
      const entries: LeadRowEntry[] = filteredLeads
        .filter(lead => Boolean(lead.linkedCrmCustomerId))
        .map(lead => ({kind: 'lead', lead, draft: draftByLead.get(lead.id) ?? null}));
      return {
        allEntries: entries,
        chipDefs: [],
        singleLabel: `共 ${entries.length} 家已转客户`,
      };
    }

    // dnc
    const entries: LeadRowEntry[] = filteredLeads
      .filter(lead => lead.dnc)
      .map(lead => ({kind: 'lead', lead, draft: draftByLead.get(lead.id) ?? null}));
    return {
      allEntries: entries,
      chipDefs: [],
      singleLabel: `共 ${entries.length} 家已禁联企业`,
    };
  }, [view, filteredLeads, followups, logs, leadById, draftByLead, committedQuery]);

  function matchesChip(entry: DirectoryEntry, chip: string): boolean {
    if (chip === 'any') return true;
    if (entry.kind === 'lead') {
      if (chip === 'check') return leadNeedsVerification(entry.lead, entry.draft, logsByLead);
      if (chip === 'checked') return isLeadQualified(entry.lead);
      if (chip === 'sent') return isLeadContacted(entry.lead, entry.draft);
      return true;
    }
    if (entry.kind === 'contact') {
      if (chip === 'primary') return Boolean(entry.contact.isPrimary) || entry.index === 0;
      if (chip === 'without') return !entry.contact.email?.trim();
      return true;
    }
    if (entry.kind === 'followup') {
      if (chip === 'over') return entry.urgency === 'overdue';
      if (chip === 'today') return entry.urgency === 'today';
      if (chip === 'soon') return entry.urgency === 'upcoming';
      return true;
    }
    return entry.category === chip;
  }

  const visibleEntries = useMemo(
    () => allEntries.filter(entry => matchesChip(entry, chipFilter)),
    [allEntries, chipFilter],
  );

  const totalPages = Math.max(1, Math.ceil(visibleEntries.length / pageSize));
  const safePage = Math.max(0, Math.min(totalPages - 1, page));
  const pageItems = visibleEntries.slice(safePage * pageSize, (safePage + 1) * pageSize);

  const columns: string[] =
    view === 'all'
      ? ['企业 / 市场', '经营地址', '姓名 / 职位', '总机 / 邮箱', '当前状态', '操作']
      : view === 'contacts'
        ? ['企业 / 市场', '姓名 / 职位', '直线 / WhatsApp', '邮箱 / 备注', '操作']
        : view === 'due'
          ? ['企业 / 市场', '提醒 / 对象', '到期日', '进度', '操作']
          : view === 'logs' || view === 'feedback'
            ? ['企业 / 市场', '时间', '联系人 / 邮箱', '事件 / 结果', '操作']
            : view === 'draft'
              ? ['企业 / 市场', '收件人', '主题', '状态', '操作']
              : view === 'dnc'
                ? ['企业 / 市场', '联系人', '禁联说明', '状态', '操作']
                : ['企业 / 市场', '联系人', 'CRM 客户', '状态', '操作'];

  const isRich = columns.length === 6;

  async function handleQuickMaps(lead: LeadSummary) {
    const addr = primaryOperatingAddress(lead);
    if (!addr) return;
    const result = await openProspectMapsUrl(buildAddressMapsUrl(lead, addr));
    if (!result.ok) {
      onNotify(result.error ?? '未能打开 Google Maps', 'error');
    }
  }

  return (
    <section className="p-verify-page" data-prospecting-directory={view}>
      <div className="p-toolbar-x">
        <div className="p-flexwrap">
          {chipDefs.length > 0 ? (
            <div className="p-chips" role="group" aria-label={`${PROSPECTING_VIEW_LABELS[view]}筛选`}>
              {chipDefs.map(chip => (
                <button
                  key={chip.id}
                  type="button"
                  aria-pressed={chipFilter === chip.id}
                  onClick={() => {
                    setChipFilter(chip.id);
                    setPage(0);
                  }}
                >
                  {chip.label} {allEntries.filter(entry => matchesChip(entry, chip.id)).length}
                </button>
              ))}
            </div>
          ) : (
            <span className="p-count-summary">{singleLabel}</span>
          )}
          {sourceFilter && (
            <button type="button" className="p-btn" onClick={onClearSourceFilter}>
              {sourceModeLabel(sourceFilter)} ×
            </button>
          )}
        </div>

        <div className="p-query-tools">
          {(view === 'feedback' || view === 'logs' || view === 'due') && (
            <button
              type="button"
              className="p-btn"
              disabled={syncingReplies}
              onClick={onSyncReplies}
            >
              <LinearSyncIcon size={14}/>
              <span>{syncingReplies ? '同步中…' : '同步回信与退信'}</span>
            </button>
          )}
          <label className="p-qsearch">
            <LinearSearchIcon size={14}/>
            <input
              type="search"
              value={searchInput}
              placeholder="企业、地址、姓名、邮箱…"
              aria-label="检索企业资料"
              autoComplete="off"
              spellCheck={false}
              data-directory-search="true"
              onCompositionStart={() => { composingRef.current = true; }}
              onCompositionEnd={e => {
                composingRef.current = false;
                setCommittedQuery(e.currentTarget.value);
                setPage(0);
              }}
              onChange={e => {
                const next = e.target.value;
                setSearchInput(next);
                const nativeComposing = Boolean((e.nativeEvent as {isComposing?: boolean}).isComposing);
                if (!composingRef.current && !nativeComposing) {
                  setCommittedQuery(next);
                  setPage(0);
                }
              }}
            />
          </label>
          <button
            type="button"
            className="p-ico"
            title="更多筛选条件"
            aria-label="更多筛选条件"
            aria-pressed={showAdvanced}
            onClick={() => setShowAdvanced(prev => !prev)}
          >
            <LinearFilterIcon size={15}/>
          </button>
        </div>
      </div>

      {showAdvanced && (
        <div className="p-advanced">
          <select
            aria-label="目标市场"
            value={countryFilter}
            onChange={e => {
              setCountryFilter(e.target.value);
              setPage(0);
            }}
          >
            <option value="">全部市场</option>
            {countries.map(c => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
          <button
            type="button"
            className="p-link"
            onClick={() => {
              setChipFilter('any');
              setCountryFilter('');
              setSearchInput('');
              setCommittedQuery('');
              onClearSourceFilter();
              setPage(0);
            }}
          >
            重置筛选
          </button>
        </div>
      )}

      {pageItems.length === 0 ? (
        <div className="p-zerobox">
          <LinearBoxIcon size={28}/>
          <span>
            {view === 'draft'
              ? '暂无待审草稿（仅在人工核对门禁后才可发信，系统不会自动外发邮件）'
              : '暂无符合条件的记录'}
          </span>
          {(committedQuery || countryFilter || chipFilter !== 'any' || sourceFilter) && (
            <button
              type="button"
              className="p-btn"
              onClick={() => {
                setChipFilter('any');
                setCountryFilter('');
                setSearchInput('');
                setCommittedQuery('');
                onClearSourceFilter();
              }}
            >
              重置筛选
            </button>
          )}
        </div>
      ) : (
        <section
          role="table"
          aria-label={PROSPECTING_VIEW_LABELS[view]}
          className={`p-roster${isRich ? ' is-rich-roster' : ''}`}
        >
          <div className="p-data-row p-grid-title" role="row">
            {columns.map(col => (
              <span key={col} role="columnheader">{col}</span>
            ))}
          </div>
          <div className="p-row-scroll">
            {pageItems.map((entry, idx) => {
              if (entry.kind === 'lead') {
                const {lead, draft} = entry;
                const addr = primaryOperatingAddress(lead);
                const status = leadStatusPill(lead, draft, followups, logsByLead);
                const primaryContact = effectiveLeadContacts(lead)[0];
                return (
                  <div key={lead.id} className="p-data-row" role="row" data-lead-row-id={lead.id}>
                    <div className="p-who-cell" role="cell">
                      <button
                        type="button"
                        className="p-plain"
                        onClick={() =>
                          view === 'draft' ? onOpenDraftDrawer(lead.id) : onInspectLead(lead.id)
                        }
                      >
                        {lead.companyName}
                      </button>
                      <small>{[lead.country, lead.domain].filter(Boolean).join(' · ') || '公开线索'}</small>
                    </div>

                    {view === 'all' ? (
                      <>
                        <div role="cell">
                          <span className="p-cell-trunc" title={addr?.address || '缺经营地址'}>
                            {addr?.address || '缺经营地址'}
                          </span>
                          <small className="p-cell-trunc" title={lead.domain || ''}>
                            {lead.domain || '—'}
                          </small>
                        </div>
                        <div role="cell">
                          <span className="p-cell-trunc" title={primaryContact?.name || lead.contactPerson || '—'}>
                            {primaryContact?.name || lead.contactPerson || '—'}
                          </span>
                          <small>{primaryContact?.title || lead.contactTitle || '—'}</small>
                        </div>
                        <div role="cell">
                          <span className="p-cell-trunc" title={lead.phone || '总机待补'}>
                            {lead.phone || '总机待补'}
                          </span>
                          <small className="p-cell-trunc" title={lead.email || '缺邮箱'}>
                            {lead.email || '缺邮箱'}
                          </small>
                        </div>
                        <div role="cell">
                          <span className={`p-pill ${status.tone}`}>{status.label}</span>
                        </div>
                        <div className="p-end-cell" role="cell">
                          {addr && (
                            <button
                              type="button"
                              className="p-ico"
                              title="Google Maps 核址"
                              aria-label={`Google Maps 核址 ${lead.companyName}`}
                              onClick={() => void handleQuickMaps(lead)}
                            >
                              <LinearPinIcon size={14}/>
                            </button>
                          )}
                          <button
                            type="button"
                            className="p-link"
                            onClick={() => onInspectLead(lead.id)}
                          >
                            查看
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <div role="cell">
                          <span className="p-cell-trunc" title={lead.contactPerson || '—'}>
                            {lead.contactPerson || '—'}
                          </span>
                          <small className="p-cell-trunc" title={lead.email || '缺邮箱'}>
                            {lead.email || '缺邮箱'}
                          </small>
                        </div>
                        <div role="cell">
                          <span className="p-cell-trunc">
                            {view === 'draft'
                              ? (draft?.editedSubject || '待生成首封开发信')
                              : view === 'crm'
                                ? (lead.linkedCrm?.name || lead.linkedCrmCustomerId || '已关联 CRM')
                                : (lead.outreachEligibility.reason || '永久禁联，已停止后续联系')}
                          </span>
                        </div>
                        <div role="cell">
                          <span className={`p-pill ${status.tone}`}>{status.label}</span>
                        </div>
                        <div className="p-end-cell" role="cell">
                          <button
                            type="button"
                            className="p-link"
                            onClick={() =>
                              view === 'draft'
                                ? onOpenDraftDrawer(lead.id)
                                : view === 'crm' || view === 'dnc'
                                  ? onOpenFollowupDrawer(lead.id)
                                  : onInspectLead(lead.id)
                            }
                          >
                            {view === 'draft' ? '审草稿' : '查看记录'}
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              }

              if (entry.kind === 'contact') {
                const {lead, contact} = entry;
                return (
                  <div key={`${lead.id}-${contact.id}`} className="p-data-row" role="row">
                    <div className="p-who-cell" role="cell">
                      <button type="button" className="p-plain" onClick={() => onInspectLead(lead.id)}>
                        {lead.companyName}
                      </button>
                      <small>{lead.country || '—'}</small>
                    </div>
                    <div role="cell">
                      <span className="p-cell-trunc" title={contact.name}>
                        {contact.name}
                        {contact.isPrimary && <span className="p-main-who">主要</span>}
                      </span>
                      <small>{contact.title || '—'}</small>
                    </div>
                    <div role="cell">
                      <span className="p-cell-trunc">{contact.phone || '暂无直线'}</span>
                      <small>{contact.whatsapp ? `WhatsApp ${contact.whatsapp}` : ''}</small>
                    </div>
                    <div role="cell">
                      <span className="p-cell-trunc" title={contact.email || '缺邮箱'}>
                        {contact.email || '缺邮箱'}
                      </span>
                      <small>{contact.note || '—'}</small>
                    </div>
                    <div className="p-end-cell" role="cell">
                      <button type="button" className="p-link" onClick={() => onInspectLead(lead.id)}>
                        编辑
                      </button>
                    </div>
                  </div>
                );
              }

              if (entry.kind === 'followup') {
                const {item, urgency} = entry;
                const pillTone = urgency === 'overdue' ? 'rose' : urgency === 'today' ? 'amber' : 'slate';
                const pillText = urgency === 'overdue' ? '已逾期' : urgency === 'today' ? '今天到期' : '未到期';
                return (
                  <div key={item.id} className="p-data-row" role="row" data-followup-row-id={item.id}>
                    <div className="p-who-cell" role="cell">
                      <button
                        type="button"
                        className="p-plain"
                        onClick={() => onOpenFollowupDrawer(item.leadId)}
                      >
                        {item.lead.companyName}
                      </button>
                      <small>{item.lead.country || '—'}</small>
                    </div>
                    <div role="cell">
                      <span>{followupStepLabel(item.stepKind)}</span>
                      <small>{item.lead.contactPerson || item.lead.email || '—'}</small>
                    </div>
                    <div role="cell" className="p-tabular">
                      <span>{formatShanghaiDateTime(item.dueAt)}</span>
                    </div>
                    <div role="cell">
                      <span className={`p-pill ${pillTone}`}>{pillText}</span>
                    </div>
                    <div className="p-end-cell" role="cell">
                      <button
                        type="button"
                        className="p-link"
                        onClick={() => onOpenFollowupDrawer(item.leadId)}
                      >
                        处理跟进
                      </button>
                    </div>
                  </div>
                );
              }

              const {log, lead} = entry;
              const logMeta = contactLogKindMeta(log.eventKind);
              const tone =
                logMeta.tone === 'ok'
                  ? 'emerald'
                  : logMeta.tone === 'danger'
                    ? 'rose'
                    : logMeta.tone === 'warn'
                      ? 'amber'
                      : 'slate';
              const ts = formatShanghaiDateTime(log.occurredAt).split(' ');
              return (
                <div key={`${log.id}-${idx}`} className="p-data-row" role="row" data-log-row-id={log.id}>
                  <div className="p-who-cell" role="cell">
                    <button
                      type="button"
                      className="p-plain"
                      onClick={() => onOpenFollowupDrawer(log.leadId)}
                    >
                      {lead?.companyName || log.contactEmail || '企业线索'}
                    </button>
                    <small>{lead?.country || '—'}</small>
                  </div>
                  <div role="cell" className="p-tabular">
                    <span>{ts[0] ?? '—'}</span>
                    <small>{ts[1] ?? ''}</small>
                  </div>
                  <div role="cell">
                    <span className="p-cell-trunc">{lead?.contactPerson || '—'}</span>
                    <small className="p-cell-trunc" title={log.contactEmail}>
                      {log.contactEmail || '—'}
                    </small>
                  </div>
                  <div role="cell">
                    <span className={`p-pill ${tone}`}>{logMeta.label}</span>
                    {log.note && <small className="p-cell-trunc" title={log.note}>{log.note}</small>}
                  </div>
                  <div className="p-end-cell" role="cell">
                    <button
                      type="button"
                      className="p-link"
                      onClick={() => onOpenFollowupDrawer(log.leadId)}
                    >
                      {log.eventKind === 'replied' && lead && !lead.linkedCrmCustomerId ? '转客户' : '看记录'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="p-bottom-pager">
            <span className="p-tabular">共 {visibleEntries.length} 条</span>
            <div className="p-flex">
              <select
                aria-label="每页条数"
                value={pageSize}
                onChange={e => {
                  setPageSize(Number(e.target.value));
                  setPage(0);
                }}
              >
                {[10, 20, 50].map(n => (
                  <option key={n} value={n}>{n} 条 / 页</option>
                ))}
              </select>
              <button
                type="button"
                className="p-ico"
                aria-label="上一页"
                title="上一页"
                disabled={safePage <= 0}
                onClick={() => setPage(prev => Math.max(0, prev - 1))}
              >
                <LinearChevronLeftIcon size={14}/>
              </button>
              <span className="p-tabular">{safePage + 1} / {totalPages}</span>
              <button
                type="button"
                className="p-ico"
                aria-label="下一页"
                title="下一页"
                disabled={safePage + 1 >= totalPages}
                onClick={() => setPage(prev => Math.min(totalPages - 1, prev + 1))}
              >
                <LinearChevronRightIcon size={14}/>
              </button>
            </div>
          </div>
        </section>
      )}
    </section>
  );
}
