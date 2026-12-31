import {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  LinearCloseIcon, LinearDocsIcon, LinearExpandOutIcon, LinearMailIcon,
  LinearPhoneIcon, LinearPlusIcon, LinearWhatsAppIcon,
} from '../shared/LinearIcons';
import {
  CRM_ACTIVE_TIERS, CRM_OPPORTUNITY_STAGES, CRM_OPPORTUNITY_STATUSES, CRM_STAGE_LABELS,
  type CrmActiveTier, type CrmEvent, type CrmOpportunity, type CrmOpportunityStage,
  type CrmOpportunityStatus, type CrmTagDefinition, type CrmTagDimension,
} from '../crm-domain';
import {languages, languageNames} from '../companies';
import {CUSTOMER_CURRENCIES, currencyNames, uid, type Customer, type Language} from '../domain';
import type {CustomerInput as Draft} from '../customers';
import {stageNames} from '../orders/OrderStage';
import {fetchCustomerTimeline} from '../shared/crm-client';
import type {BotCrmUpdate} from '../bot-types';
import {useSession} from '../shared/Accounts';
import {dispatchBotsInvalidate, fetchBotCrmUpdates, undoBotCrmUpdate} from '../shared/bots-client';
import {isAbortError, useCrmStore} from '../shared/crm-store';
import {ModulePendingBadge} from '../shared/ModulePendingBadge';
import {useStore} from '../shared/store-context';
import {
  CRM_ACTIVE_TIER_LABELS, CRM_EVENT_KIND_LABELS, CRM_STAGE_INDEX, CRM_STATUS_LABELS,
  CRM_TAG_DIMENSION_LABELS, formatCrmTime, opportunityBadge, type CrmProfileRow,
} from '../shared/crm-view-model';
import {Btn, preventImeSubmit} from '../shared/ui';
import type {CustomerSummary} from './customer-views';
import {CustomerItinerarySection} from './CustomerItinerarySection';
import {isSafeExternalUrl} from './model';
import type {CrmProfileDraft} from './useCustomerDraft';

const EDITABLE_TAG_DIMENSIONS: readonly CrmTagDimension[] = [
  'volume', 'role', 'first_source', 'channel', 'interest', 'concern', 'custom',
];

function OpportunityRow({
  opp,
  lossReasonTags,
  onSave,
}: {
  opp: CrmOpportunity;
  lossReasonTags: readonly CrmTagDefinition[];
  onSave: (next: CrmOpportunity) => Promise<boolean>;
}) {
  const [stage, setStage] = useState<CrmOpportunityStage>(opp.stage);
  const [status, setStatus] = useState<CrmOpportunityStatus>(opp.status);
  const [pausedResumeDate, setPausedResumeDate] = useState((opp.pausedResumeDate ?? '').slice(0, 10));
  const [lossReasonTagIds, setLossReasonTagIds] = useState<string[]>(opp.lossReasonTagIds);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setStage(opp.stage);
    setStatus(opp.status);
    setPausedResumeDate((opp.pausedResumeDate ?? '').slice(0, 10));
    setLossReasonTagIds(opp.lossReasonTagIds);
  }, [opp]);

  const changed = stage !== opp.stage
    || status !== opp.status
    || pausedResumeDate !== (opp.pausedResumeDate ?? '').slice(0, 10)
    || JSON.stringify(lossReasonTagIds) !== JSON.stringify(opp.lossReasonTagIds);

  const badge = opportunityBadge({stage: opp.stage, status: opp.status});

  async function commit() {
    if (saving || !changed) return;
    setSaving(true);
    const now = new Date().toISOString();
    try {
      const next: CrmOpportunity = {
        ...opp,
        stage,
        status,
        pausedResumeDate: status === 'paused' && pausedResumeDate ? pausedResumeDate : undefined,
        wonAt: status === 'won' ? (opp.wonAt ?? now) : opp.wonAt,
        wonBasis: status === 'won' ? (opp.wonBasis ?? 'manual') : opp.wonBasis,
        lostAt: status === 'lost' ? (opp.lostAt ?? now) : opp.lostAt,
        lostFromStage: status === 'lost' ? (opp.lostFromStage ?? opp.stage) : opp.lostFromStage,
        lossReasonTagIds: status === 'lost' ? lossReasonTagIds : [],
      };
      await onSave(next);
    } finally {
      setSaving(false);
    }
  }

  return (
    <li className="crm-opp-row">
      <div className="crm-opp-head">
        <div className="crm-opp-title">
          <strong>{opp.title}</strong>
          {opp.isPrimary && <span className="crm-pill-sm is-slate">主商机</span>}
          <span className={`crm-pill-sm is-${badge.tone}`}>{badge.label}</span>
        </div>
        {changed && (
          <Btn primary disabled={saving} onClick={() => void commit()}>
            {saving ? '保存中…' : '更新商机'}
          </Btn>
        )}
      </div>
      <div className="crm-opp-controls">
        <label className="form-field">
          <span>商机阶段</span>
          <select disabled={saving} value={stage} onChange={e => setStage(e.target.value as CrmOpportunityStage)}>
            {CRM_OPPORTUNITY_STAGES.map(s => <option key={s} value={s}>{s} {CRM_STAGE_LABELS[s]}</option>)}
          </select>
        </label>
        <label className="form-field">
          <span>状态</span>
          <select disabled={saving} value={status} onChange={e => setStatus(e.target.value as CrmOpportunityStatus)}>
            {CRM_OPPORTUNITY_STATUSES.map(st => <option key={st} value={st}>{CRM_STATUS_LABELS[st]}</option>)}
          </select>
        </label>
        {status === 'paused' && (
          <label className="form-field crm-span-2">
            <span>恢复提醒日期</span>
            <input
              type="date"
              disabled={saving}
              value={pausedResumeDate}
              onChange={e => setPausedResumeDate(e.target.value)}
            />
          </label>
        )}
        {status === 'lost' && lossReasonTags.length > 0 && (
          <div className="crm-span-2 crm-tag-picker-block">
            <span className="crm-picker-label">丢单原因</span>
            <div className="crm-pill-group">
              {lossReasonTags.map(tag => {
                const active = lossReasonTagIds.includes(tag.id);
                return (
                  <button
                    key={tag.id}
                    type="button"
                    disabled={saving}
                    className={`crm-tag-toggle${active ? ` is-selected is-${tag.tone}` : ''}`}
                    aria-pressed={active}
                    onClick={() => setLossReasonTagIds(prev => (
                      prev.includes(tag.id) ? prev.filter(id => id !== tag.id) : [...prev, tag.id]
                    ))}
                  >
                    {tag.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </li>
  );
}

export function CustomerDetailDrawer({
  masterDraft,
  setMasterDraft,
  crmDraft,
  setCrmDraft,
  isNew,
  customer,
  profile,
  opportunities,
  customerTags,
  catalog,
  orderHint,
  summary,
  dirty,
  saving,
  onClose,
  onSave,
  onRevert,
  onNewQuote,
  onArchive,
  onRestore,
  onAddLog,
  resolving,
  onResolveReply,
  onToggleDisable,
  onSaveOpportunity,
  onAcceptOrderHint,
  onToggleTag,
}: {
  masterDraft: Draft;
  setMasterDraft: (d: Draft) => void;
  crmDraft: CrmProfileDraft;
  setCrmDraft: (d: CrmProfileDraft) => void;
  isNew: boolean;
  customer?: Customer;
  profile?: CrmProfileRow;
  opportunities: readonly CrmOpportunity[];
  customerTags: readonly CrmTagDefinition[];
  catalog: readonly CrmTagDefinition[];
  orderHint?: CrmOpportunityStage | null;
  summary?: CustomerSummary;
  dirty: boolean;
  saving: boolean;
  onClose: () => void;
  onSave: () => void;
  onRevert: () => void;
  onNewQuote: () => void;
  onArchive: () => void;
  onRestore: () => void;
  onAddLog: () => void;
  resolving: boolean;
  onResolveReply?: () => void;
  onToggleDisable?: () => void;
  onSaveOpportunity: (opp: CrmOpportunity, isNew?: boolean) => Promise<boolean>;
  onAcceptOrderHint: (opp: CrmOpportunity, stage: CrmOpportunityStage) => Promise<void>;
  onToggleTag: (tagId: string, linked: boolean) => Promise<void>;
}) {
  const crm = useCrmStore();
  const {notify, syncExternalWorkspace} = useStore();
  const {openAccess} = useSession();
  const setMaster = (patch: Partial<Draft>) => setMasterDraft({...masterDraft, ...patch});
  const setCrm = (patch: Partial<CrmProfileDraft>) => setCrmDraft({...crmDraft, ...patch});

  const orders = summary?.orders ?? [];
  const archived = Boolean(profile?.archivedAt);
  const legacyCrm = customer?.crm;

  // Inline new opportunity form
  const [addingOpp, setAddingOpp] = useState(false);
  const [newOppTitle, setNewOppTitle] = useState('');
  const [newOppStage, setNewOppStage] = useState<CrmOpportunityStage>('S1');
  const [creatingOpp, setCreatingOpp] = useState(false);

  // On-demand unified timeline
  const [timeline, setTimeline] = useState<CrmEvent[]>([]);
  const [timelineCursor, setTimelineCursor] = useState<string | null>(null);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [timelineError, setTimelineError] = useState('');
  const [timelineRevision, setTimelineRevision] = useState(0);
  const timelineRequest = useRef(0);

  const customerId = customer?.id;
  const [aiUpdate, setAiUpdate] = useState<BotCrmUpdate>();
  const [undoing, setUndoing] = useState(false);
  useEffect(() => {
    setAiUpdate(undefined);
    if (!customerId || openAccess) return;
    const controller = new AbortController();
    void fetchBotCrmUpdates(customerId, controller.signal).then(({items}) => {
      if (!controller.signal.aborted) setAiUpdate(items.find(item => item.canUndo && item.customerId === customerId));
    }).catch(() => {
      if (!controller.signal.aborted) setAiUpdate(undefined);
    });
    return () => controller.abort();
  }, [customerId, openAccess, crm.snapshot]);

  async function undoUpdate(update: BotCrmUpdate) {
    if (undoing) return;
    setUndoing(true);
    try {
      const result = await crm.trackRequest(signal => undoBotCrmUpdate(update.jobId, signal));
      setAiUpdate(current => current?.jobId === result.jobId ? undefined : current);
      setTimelineRevision(value => value + 1);
      dispatchBotsInvalidate('crm-store');
      const workspace = await syncExternalWorkspace();
      const refreshed = await crm.refresh();
      notify(refreshed && (workspace === 'synced' || workspace === 'noop') ? {text: result.summary, kind: 'success'} : {text: '已撤销，请刷新客户档案', kind: 'info'});
    } catch (error) {
      if (!isAbortError(error)) notify({text: '暂时无法撤销，请刷新后重试', kind: 'error'});
    } finally {
      setUndoing(false);
    }
  }

  const loadTimeline = useCallback(async (cursor?: string) => {
    if (!customerId) return;
    const request = ++timelineRequest.current;
    setTimelineLoading(true);
    setTimelineError('');
    try {
      const page = await crm.trackRequest(signal => fetchCustomerTimeline(customerId, {limit: 20, cursor}, signal));
      if (request !== timelineRequest.current) return;
      setTimeline(prev => (cursor ? [...prev, ...page.events] : page.events));
      setTimelineCursor(page.nextCursor);
    } catch (err) {
      if (request !== timelineRequest.current || isAbortError(err)) return;
      setTimelineError(err instanceof Error && err.message ? err.message : '跟进时间线暂时无法读取');
    } finally {
      if (request === timelineRequest.current) setTimelineLoading(false);
    }
  }, [customerId, crm.trackRequest]);

  useEffect(() => {
    if (!customerId) {
      setTimeline([]);
      setTimelineCursor(null);
      return;
    }
    void loadTimeline();
    return () => { timelineRequest.current++; };
  }, [customerId, crm.eventsRevision, timelineRevision, loadTimeline]);

  const sortedOpps = useMemo(
    () => [...opportunities].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.id.localeCompare(b.id)),
    [opportunities],
  );
  const primaryOpp = sortedOpps.find(o => o.isPrimary) ?? sortedOpps[0];
  const showOrderHint = Boolean(
    orderHint && primaryOpp && primaryOpp.status === 'open' && CRM_STAGE_INDEX[primaryOpp.stage] < CRM_STAGE_INDEX[orderHint],
  );

  const linkedTagIds = useMemo(() => new Set(customerTags.map(t => t.id)), [customerTags]);
  const lossReasonTags = useMemo(
    () => catalog.filter(t => !t.disabled && t.dimension === 'loss_reason'),
    [catalog],
  );
  const enabledTagsByDim = useMemo(
    () => EDITABLE_TAG_DIMENSIONS
      .map(dim => ({
        dim,
        label: CRM_TAG_DIMENSION_LABELS[dim],
        tags: catalog.filter(t => !t.disabled && t.dimension === dim),
      }))
      .filter(g => g.tags.length > 0),
    [catalog],
  );

  async function handleCreateOpp() {
    if (!customer || creatingOpp) return;
    const title = newOppTitle.trim();
    if (!title) return;
    setCreatingOpp(true);
    try {
      const ok = await onSaveOpportunity({
        id: `opp:${uid()}`,
        customerId: customer.id,
        title,
        isPrimary: opportunities.length === 0,
        stage: newOppStage,
        status: 'open',
        historicalWon: false,
        lossReasonTagIds: [],
        linkedOrderIds: [],
        version: 0,
      }, true);
      if (ok) {
        setAddingOpp(false);
        setNewOppTitle('');
        setNewOppStage('S1');
      }
    } finally {
      setCreatingOpp(false);
    }
  }

  return (
    <form className="crm-drawer-form" onKeyDown={preventImeSubmit} onSubmit={e => { e.preventDefault(); onSave(); }}>
      <header className="crm-drawer-head">
        <div className="crm-drawer-title">
          <h2>{isNew ? '新建客户' : masterDraft.name || '未命名客户'}</h2>
          {customer && (
            <small>
              {profile?.tier ? `${profile.tier} 档` : '客户档案'}
              {archived ? ' · 已归档' : ''}
              {summary && summary.orderCount > 0 ? ` · ${summary.orderCount} 张订单（${summary.totalSummary}）` : ''}
            </small>
          )}
        </div>
        <div className="crm-drawer-head-right">
          {!isNew && customer && (
            <span className="crm-chan-icons" aria-label="联系方式">
              <span className={customer.email?.trim() ? '' : 'is-dim'} title={customer.email?.trim() ? `邮箱：${customer.email}` : '未填邮箱'}>
                <LinearMailIcon size={14} />
              </span>
              <span className={customer.phone?.trim() ? '' : 'is-dim'} title={customer.phone?.trim() ? `电话：${customer.phone}` : '未填电话'}>
                <LinearPhoneIcon size={14} />
              </span>
              <span className={legacyCrm?.whatsappUrl ? '' : 'is-dim'} title={legacyCrm?.whatsappUrl ? 'WhatsApp' : '未关联 WhatsApp'}>
                <LinearWhatsAppIcon size={14} />
              </span>
            </span>
          )}
          <button type="button" className="icon-btn" aria-label="关闭客户详情" onClick={onClose}>
            <LinearCloseIcon size={16} />
          </button>
        </div>
      </header>

      {aiUpdate && aiUpdate.customerId === customerId && (
        <div className="crm-drawer-quickbar" role="status">
          <small>AI 刚更新了{aiUpdate.appliedFields.join('、')}（{formatCrmTime(aiUpdate.appliedAt)}）</small>
          <Btn quiet disabled={undoing || saving || dirty} title={dirty ? '请先保存或撤销手动修改' : undefined} onClick={() => void undoUpdate(aiUpdate)}>
            {undoing ? '撤销中…' : '一键撤销'}
          </Btn>
        </div>
      )}
      {!isNew && customer && (
        <div className="crm-drawer-quickbar">
          <Btn onClick={onNewQuote}>为他新建报价单</Btn>
          <Btn onClick={onAddLog}>记跟进</Btn>
          <ModulePendingBadge module="crm" objectId={customer.id} compact onNotify={notify}/>
          {onResolveReply && <Btn disabled={resolving} onClick={onResolveReply}>
            {resolving ? '处理中…' : '标记无需回复'}
          </Btn>}
          {isSafeExternalUrl(legacyCrm?.whatsappUrl) && (
            <a className="btn" href={legacyCrm?.whatsappUrl} target="_blank" rel="noopener noreferrer">
              <LinearWhatsAppIcon size={14} />WhatsApp<LinearExpandOutIcon size={13} />
            </a>
          )}
          {isSafeExternalUrl(legacyCrm?.metaUrl) && (
            <a className="btn" href={legacyCrm?.metaUrl} target="_blank" rel="noopener noreferrer">
              Meta 会话<LinearExpandOutIcon size={13} />
            </a>
          )}
          {archived
            ? <Btn onClick={onRestore}>恢复跟进</Btn>
            : <Btn quiet onClick={onArchive}>移入归档</Btn>}
        </div>
      )}

      <div className="crm-drawer-scroll">
        {/* Section 1: Opportunities */}
        {!isNew && customer && (
          <section className="crm-section">
            <div className="crm-section-head">
              <h3>商机进度（<span className="crm-num">{sortedOpps.length}</span>）</h3>
              <button
                type="button"
                className="btn quiet crm-op-btn"
                onClick={() => setAddingOpp(v => !v)}
              >
                <LinearPlusIcon size={13} />新建商机
              </button>
            </div>

            {showOrderHint && primaryOpp && orderHint && (
              <div className="crm-hint-bar" role="status">
                <span>检测到关联订单，可推进主商机至 <strong>{orderHint} {CRM_STAGE_LABELS[orderHint]}</strong></span>
                <button
                  type="button"
                  className="btn quiet crm-op-btn"
                  onClick={() => void onAcceptOrderHint(primaryOpp, orderHint)}
                >
                  确认推进
                </button>
              </div>
            )}

            {addingOpp && (
              <div className="crm-new-opp-bar">
                <input
                  maxLength={120}
                  value={newOppTitle}
                  onChange={e => setNewOppTitle(e.target.value)}
                  placeholder="输入新商机名称（例如：二期复购 / 200kW 逆变器）"
                  aria-label="新商机名称"
                />
                <select
                  aria-label="新商机初始阶段"
                  value={newOppStage}
                  onChange={e => setNewOppStage(e.target.value as CrmOpportunityStage)}
                >
                  {CRM_OPPORTUNITY_STAGES.map(s => <option key={s} value={s}>{s} {CRM_STAGE_LABELS[s]}</option>)}
                </select>
                <Btn primary disabled={creatingOpp || !newOppTitle.trim()} onClick={() => void handleCreateOpp()}>
                  {creatingOpp ? '创建中…' : '创建'}
                </Btn>
              </div>
            )}

            {sortedOpps.length > 0 ? (
              <ul className="crm-opp-list">
                {sortedOpps.map(opp => (
                  <OpportunityRow
                    key={opp.id}
                    opp={opp}
                    lossReasonTags={lossReasonTags}
                    onSave={next => onSaveOpportunity(next, false)}
                  />
                ))}
              </ul>
            ) : (
              <p className="ov-muted-empty">暂无商机，点击右上角「新建商机」即可开始推进。</p>
            )}
          </section>
        )}

        {/* Section 2: CRM Tier, Tags & Follow-up Profile */}
        <section className="crm-section">
          <h3>客户档位与跟进画像</h3>
          <div className="crm-form-2">
            <label className="form-field">
              <span>客户档位</span>
              <select value={crmDraft.tier} onChange={e => setCrm({tier: e.target.value as CrmActiveTier | ''})}>
                <option value="">未分档</option>
                {CRM_ACTIVE_TIERS.map(t => <option key={t} value={t}>{CRM_ACTIVE_TIER_LABELS[t]}</option>)}
              </select>
            </label>
            <label className="form-field">
              <span>跟进人</span>
              <input value={crmDraft.owner} onChange={e => setCrm({owner: e.target.value})} placeholder="输入负责人姓名" />
            </label>
            <label className="form-field">
              <span>下次跟进日期</span>
              <input type="date" value={crmDraft.nextFollowup} onChange={e => setCrm({nextFollowup: e.target.value})} />
            </label>
            <label className="form-field">
              <span>城市 / 目的港</span>
              <input maxLength={300} value={crmDraft.cityPort} onChange={e => setCrm({cityPort: e.target.value})} placeholder="填写城市或目的港" />
            </label>
            <label className="form-field">
              <span>采购周期</span>
              <input value={crmDraft.cycle} onChange={e => setCrm({cycle: e.target.value})} placeholder="例如：两周内 / 一个月内" />
            </label>
            <label className="form-field crm-checkbox-field">
              <span>跟进提醒</span>
              <span className="crm-checkbox-row">
                <input
                  type="checkbox"
                  checked={crmDraft.doNotContact}
                  onChange={e => setCrm({doNotContact: e.target.checked})}
                />
                <span>免打扰（暂停到期提醒）</span>
              </span>
            </label>
            <label className="form-field crm-span-2">
              <span>核心需求与规格</span>
              <textarea
                maxLength={4000}
                className="paste-area"
                rows={2}
                value={crmDraft.needs}
                onChange={e => setCrm({needs: e.target.value})}
              />
            </label>
            <label className="form-field crm-span-2">
              <span>建议下一步</span>
              <input
                maxLength={2000}
                value={crmDraft.nextAction}
                onChange={e => setCrm({nextAction: e.target.value})}
                placeholder="例如：确认规格、首批数量和交货地"
              />
            </label>
            <label className="form-field crm-span-2">
              <span>最新沟通摘要（仅内部可见）</span>
              <textarea
                maxLength={4000}
                className="paste-area"
                rows={2}
                value={crmDraft.latestSummary}
                onChange={e => setCrm({latestSummary: e.target.value})}
              />
            </label>
          </div>

          {!isNew && customer && (
            <div className="crm-drawer-tags">
              <div className="crm-section-head">
                <h4>客户标签</h4>
                <select
                  aria-label="添加客户标签"
                  value=""
                  onChange={e => {
                    if (e.target.value) void onToggleTag(e.target.value, false);
                  }}
                >
                  <option value="">+ 添加标签…</option>
                  {enabledTagsByDim.map(g => (
                    <optgroup key={g.dim} label={g.label}>
                      {g.tags.map(tag => (
                        <option key={tag.id} value={tag.id} disabled={linkedTagIds.has(tag.id)}>
                          {tag.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </div>
              <div className="crm-pill-group">
                {customerTags.filter(t => t.dimension !== 'loss_reason').map(tag => (
                  <button
                    key={tag.id}
                    type="button"
                    className={`crm-pill-sm is-${tag.tone} crm-pill-removable`}
                    title="点击移除该标签"
                    onClick={() => void onToggleTag(tag.id, true)}
                  >
                    <span>{tag.label}</span>
                    <LinearCloseIcon size={11} />
                  </button>
                ))}
                {customerTags.filter(t => t.dimension !== 'loss_reason').length === 0 && (
                  <span className="crm-muted-dash">暂无标签，可从右侧下拉添加</span>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Section 3: Master Billing & Contact Info (workspace_state) */}
        <section className="crm-section">
          <h3>单证开票与联系资料</h3>
          <div className="crm-form-2">
            <label className="form-field crm-span-2">
              <span>客户 / 公司名称 <b className="required">*</b></span>
              <input
                value={masterDraft.name}
                onChange={e => setMaster({name: e.target.value})}
                placeholder="印在报价单 / PI / 合同买方栏"
                aria-required="true"
              />
            </label>
            <label className="form-field crm-span-2">
              <span>详细地址</span>
              <input value={masterDraft.address} onChange={e => setMaster({address: e.target.value})} />
            </label>
            <label className="form-field">
              <span>联系人</span>
              <input value={masterDraft.contact} onChange={e => setMaster({contact: e.target.value})} />
            </label>
            <label className="form-field">
              <span>电话 / WhatsApp</span>
              <input value={masterDraft.phone} onChange={e => setMaster({phone: e.target.value})} />
            </label>
            <label className="form-field">
              <span>税号 / 注册号</span>
              <input value={masterDraft.registration} onChange={e => setMaster({registration: e.target.value})} />
            </label>
            <label className="form-field">
              <span>邮箱</span>
              <input type="email" value={masterDraft.email} onChange={e => setMaster({email: e.target.value})} />
            </label>
            <label className="form-field">
              <span>常用单据语言</span>
              <select
                value={masterDraft.language ?? ''}
                onChange={e => setMaster({language: (e.target.value || undefined) as Language | undefined})}
              >
                <option value="">跟模板走</option>
                {languages.map(l => <option key={l} value={l}>{languageNames[l]}</option>)}
              </select>
            </label>
            <label className="form-field">
              <span>常用币种</span>
              <select
                value={masterDraft.currency ?? ''}
                onChange={e => setMaster({currency: e.target.value || undefined})}
              >
                <option value="">不指定</option>
                {CUSTOMER_CURRENCIES.map(code => <option key={code} value={code}>{currencyNames[code]}</option>)}
              </select>
            </label>
            <label className="form-field crm-span-2">
              <span>内部备注</span>
              <textarea
                className="paste-area"
                rows={2}
                value={masterDraft.note}
                onChange={e => setMaster({note: e.target.value})}
                placeholder="底价区间、特殊付款习惯等，绝不印在单据上"
              />
            </label>
          </div>
        </section>

        {/* Section 3.5: Linked Itineraries & Offline Meeting Minutes */}
        {!isNew && customer && (
          <CustomerItinerarySection
            customer={customer}
            onSyncedToTimeline={() => {
              setTimelineRevision(value => value + 1);
              void crm.refresh();
            }}
          />
        )}

        {/* Section 4: Linked Orders & On-Demand Unified Timeline */}
        {!isNew && customer && (
          <section className="crm-section">
            <h3>关联单证与跟进时间线</h3>
            {orders.length > 0 && (
              <ul className="customer-orders cust-timeline">
                {orders.map(o => (
                  <li key={o.id}>
                    <Link to={`/orders/${o.id}/buyer`}>
                      <LinearDocsIcon size={16} />
                      <span className="cust-tl-main">
                        <strong>{o.number}</strong>
                        <small>{o.date || '未设日期'} · {stageNames[o.stage]}{o.companyName ? ` · ${o.companyName}` : ''}</small>
                      </span>
                      <span className="cust-tl-amount">{o.amountText}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}

            {timelineError ? (
              <div className="crm-tl-status">
                <span className="inline-error">{timelineError}</span>
                <button type="button" className="btn quiet crm-op-btn" onClick={() => void loadTimeline()}>重试</button>
              </div>
            ) : timelineLoading && !timeline.length ? (
              <p className="ov-muted-empty" role="status">正在加载跟进时间线…</p>
            ) : timeline.length > 0 ? (
              <>
                <ul className="crm-tl-logs">
                  {timeline.map(ev => (
                    <li key={ev.id}>
                      <div className="crm-tl-meta">
                        <span className="crm-mono">{formatCrmTime(ev.occurredAt)}</span>
                        {' · '}
                        <span>{CRM_EVENT_KIND_LABELS[ev.kind]}</span>
                        {ev.channel ? ` · ${ev.channel}` : ''}
                        {ev.actor ? ` · ${ev.actor}` : ''}
                      </div>
                      <strong>{ev.summary}</strong>
                      {ev.detail && <p>{ev.detail}</p>}
                    </li>
                  ))}
                </ul>
                {timelineCursor && (
                  <div className="crm-load-more">
                    <Btn quiet disabled={timelineLoading} onClick={() => void loadTimeline(timelineCursor)}>
                      {timelineLoading ? '加载中…' : '加载更多'}
                    </Btn>
                  </div>
                )}
              </>
            ) : !orders.length ? (
              <p className="ov-muted-empty">暂无历史单证或跟进记录。</p>
            ) : null}
          </section>
        )}
      </div>

      <footer className="crm-drawer-foot">
        <div>
          {onToggleDisable && (
            <Btn quiet disabled={saving} onClick={onToggleDisable}>
              {customer?.disabled ? '恢复使用' : '停用'}
            </Btn>
          )}
        </div>
        <div className="row-actions">
          {dirty && !isNew && <Btn disabled={saving} onClick={onRevert}>撤销修改</Btn>}
          <Btn primary type="submit" disabled={!dirty || saving}>
            {saving ? '保存中…' : '保存资料'}
          </Btn>
        </div>
      </footer>
    </form>
  );
}
