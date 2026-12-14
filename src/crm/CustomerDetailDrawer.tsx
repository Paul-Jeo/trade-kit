import {Link} from 'react-router-dom';
import {ArrowSquareOut, Receipt, X} from '@phosphor-icons/react';
import {CRM_STAGES, CRM_TIERS, currencyNames, type CrmStage, type CrmTier, type CrmFollowupLog, type Customer, type CustomerCrm, type Language} from '../domain';
import {languages, languageNames} from '../companies';
import {Btn, preventImeSubmit} from '../shared/ui';
import {stageNames} from '../orders/OrderStage';
import type {CustomerInput as Draft} from '../customers';
import type {CustomerSummary} from './customer-views';
import {CRM_TIER_LABELS, isArchivedCrm, isSafeExternalUrl} from './model';

export function CustomerDetailDrawer({
  draft, setDraft, isNew, customer, summary, logs, dirty, clientMode,
  onClose, onSave, onRevert, onNewQuote, onRestore, onAddLog, onToggleDisable,
}: {
  draft: Draft;
  setDraft: (d: Draft) => void;
  isNew: boolean;
  customer?: Customer;
  summary?: CustomerSummary;
  logs: CrmFollowupLog[];
  dirty: boolean;
  clientMode: boolean;
  onClose: () => void;
  onSave: () => void;
  onRevert: () => void;
  onNewQuote: () => void;
  onRestore: () => void;
  onAddLog: () => void;
  onToggleDisable?: () => void;
}) {
  const set = (patch: Partial<Draft>) => setDraft({...draft, ...patch});
  const setCrm = (patch: Partial<CustomerCrm>) => setDraft({...draft, crm: {...(draft.crm ?? {}), ...patch}});
  const crm = draft.crm ?? {};
  const orders = summary?.orders ?? [];
  const archived = customer ? isArchivedCrm(customer) : crm.tier === 'D';

  return (
    <form className="crm-drawer-form" onKeyDown={preventImeSubmit} onSubmit={e => { e.preventDefault(); onSave(); }}>
      <header className="crm-drawer-head">
        <div className="crm-drawer-title">
          <h2>{isNew ? '新建客户' : draft.name || '未命名客户'}</h2>
          {customer && (
            <small>
              {crm.role || '客户档案'}
              {summary && summary.orderCount > 0 ? ` · ${summary.orderCount} 张订单（${summary.totalSummary}）` : ''}
            </small>
          )}
        </div>
        <button type="button" className="icon-btn" aria-label="关闭客户详情" onClick={onClose}>
          <X size={18} aria-hidden />
        </button>
      </header>

      {/* Quick Action Bar */}
      {!isNew && customer && (
        <div className="crm-drawer-quickbar">
          <Btn primary onClick={onNewQuote}>为他新建报价单 →</Btn>
          <Btn onClick={onAddLog}>+ 记跟进</Btn>
          {isSafeExternalUrl(crm.whatsappUrl) && (
            <a className="btn" href={crm.whatsappUrl} target="_blank" rel="noopener noreferrer">
              WhatsApp <ArrowSquareOut size={14} aria-hidden />
            </a>
          )}
          {isSafeExternalUrl(crm.metaUrl) && (
            <a className="btn" href={crm.metaUrl} target="_blank" rel="noopener noreferrer">
              Meta 会话 <ArrowSquareOut size={14} aria-hidden />
            </a>
          )}
          {archived && <Btn onClick={onRestore}>恢复原档位</Btn>}
        </div>
      )}

      <div className="crm-drawer-scroll">
        {/* Core CRM Pipeline Controls */}
        <section className="crm-section">
          <h3>销售推进与跟进节奏</h3>
          <div className="crm-form-2">
            <label className="form-field">
              <span>销售阶段</span>
              <select value={crm.stage ?? CRM_STAGES[0]} onChange={e => setCrm({stage: e.target.value as CrmStage})}>
                {CRM_STAGES.map(st => <option key={st} value={st}>{st}</option>)}
              </select>
            </label>
            <label className="form-field">
              <span>客户档位</span>
              <select value={crm.tier ?? 'B'} onChange={e => setCrm({tier: e.target.value as CrmTier})}>
                {CRM_TIERS.map(t => <option key={t} value={t}>{CRM_TIER_LABELS[t]}</option>)}
              </select>
            </label>
            <label className="form-field">
              <span>跟进人</span>
              <input value={crm.owner ?? ''} onChange={e => setCrm({owner: e.target.value})} placeholder="例如：彭鑫宇 / Paul Zhou" />
            </label>
            <label className="form-field">
              <span>下次跟进日期</span>
              <input type="date" value={(crm.nextFollowup ?? '').slice(0, 10)} onChange={e => setCrm({nextFollowup: e.target.value})} />
            </label>
          </div>
        </section>

        {/* Trade Profile & Needs */}
        <section className="crm-section">
          <h3>外贸客户画像</h3>
          <div className="crm-form-2">
            <label className="form-field">
              <span>城市 / 目的港</span>
              <input maxLength={300} value={crm.cityPort ?? ''} onChange={e => setCrm({cityPort: e.target.value})} placeholder="例如：Cebu / Manila" />
            </label>
            <label className="form-field">
              <span>客户身份</span>
              <input value={crm.role ?? ''} onChange={e => setCrm({role: e.target.value})} placeholder="EPC/安装商、经销商" />
            </label>
            <label className="form-field">
              <span>体量分级</span>
              <input value={crm.volume ?? ''} onChange={e => setCrm({volume: e.target.value})} placeholder="例如：≥450kW 整柜大单" />
            </label>
            <label className="form-field">
              <span>采购周期</span>
              <input value={crm.cycle ?? ''} onChange={e => setCrm({cycle: e.target.value})} placeholder="例如：两周内 / 一个月内" />
            </label>
            <label className="form-field crm-span-2">
              <span>意向品牌</span>
              <input value={crm.brands ?? ''} onChange={e => setCrm({brands: e.target.value})} placeholder="例如：晶澳 JA, 隆基 LONGi, 古瑞瓦特 Growatt" />
            </label>
            <label className="form-field crm-span-2">
              <span>核心需求与规格</span>
              <textarea maxLength={4000} className="paste-area" rows={2} value={crm.needs ?? ''} onChange={e => setCrm({needs: e.target.value})} />
            </label>
          </div>
        </section>

        {!clientMode && (
          <section className="crm-section internal-only">
            <h3>最新摘要与下一步建议（仅内部可见）</h3>
            <div className="crm-form-2">
              <label className="form-field crm-span-2">
                <span>建议下一步</span>
                <input maxLength={2000} value={crm.nextAction ?? ''} onChange={e => setCrm({nextAction: e.target.value})} placeholder="例如：确认功率、首批数量和目的港" />
              </label>
              <label className="form-field crm-span-2">
                <span>最新对话摘要</span>
                <textarea maxLength={4000} className="paste-area" rows={3} value={crm.latestSummary ?? ''} onChange={e => setCrm({latestSummary: e.target.value})} />
              </label>
              <label className="form-field crm-span-2">
                <span>内部备注</span>
                <textarea className="paste-area" rows={2} value={draft.note} onChange={e => set({note: e.target.value})} placeholder="底价区间、特殊付款习惯等，绝不印在单据上" />
              </label>
            </div>
          </section>
        )}

        {/* Billing & Contact Info for Formal Docs */}
        <section className="crm-section">
          <h3>单证开票与联系资料</h3>
          <div className="crm-form-2">
            <label className="form-field crm-span-2">
              <span>客户 / 公司名称 <b className="required">*</b></span>
              <input value={draft.name} onChange={e => set({name: e.target.value})} placeholder="印在报价单 / PI / 合同买方栏" />
            </label>
            <label className="form-field crm-span-2">
              <span>详细地址</span>
              <input value={draft.address} onChange={e => set({address: e.target.value})} />
            </label>
            <label className="form-field">
              <span>联系人</span>
              <input value={draft.contact} onChange={e => set({contact: e.target.value})} />
            </label>
            <label className="form-field">
              <span>电话 / WhatsApp</span>
              <input value={draft.phone} onChange={e => set({phone: e.target.value})} />
            </label>
            <label className="form-field">
              <span>税号 / 注册号</span>
              <input value={draft.registration} onChange={e => set({registration: e.target.value})} />
            </label>
            <label className="form-field">
              <span>邮箱</span>
              <input type="email" value={draft.email} onChange={e => set({email: e.target.value})} />
            </label>
            <label className="form-field">
              <span>常用单据语言</span>
              <select value={draft.language ?? ''} onChange={e => set({language: (e.target.value || undefined) as Language | undefined})}>
                <option value="">跟模板走</option>
                {languages.map(l => <option key={l} value={l}>{languageNames[l]}</option>)}
              </select>
            </label>
            <label className="form-field">
              <span>常用币种</span>
              <select value={draft.currency ?? ''} onChange={e => set({currency: e.target.value || undefined})}>
                <option value="">不指定</option>
                {Object.entries(currencyNames).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
              </select>
            </label>
          </div>
        </section>

        {/* Unified Orders + Followup Timeline */}
        {customer && (
          <section className="crm-section">
            <h3>关联单证与跟进时间线</h3>
            {orders.length > 0 && (
              <ul className="customer-orders cust-timeline">
                {orders.map(o => (
                  <li key={o.id}>
                    <Link to={`/orders/${o.id}/buyer`}>
                      <Receipt size={16} aria-hidden />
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
            {logs.length > 0 && (
              <ul className="crm-tl-logs">
                {logs.map(l => (
                  <li key={l.id}>
                    <div className="crm-tl-meta">{l.time} · {l.channel} · {l.actionType} · {l.owner}</div>
                    <strong>{l.summary}</strong>
                    {!clientMode && l.detail && <p>{l.detail}</p>}
                  </li>
                ))}
              </ul>
            )}
            {!orders.length && !logs.length && (
              <p className="ov-muted-empty">暂无历史单证或跟进日志，可点上方「为他新建报价单」或「+ 记跟进」。</p>
            )}
          </section>
        )}
      </div>

      <footer className="crm-drawer-foot">
        <div>
          {onToggleDisable && <Btn quiet onClick={onToggleDisable}>{customer?.disabled ? '恢复使用' : '停用'}</Btn>}
        </div>
        <div className="row-actions">
          {dirty && !isNew && <Btn onClick={onRevert}>撤销修改</Btn>}
          <Btn primary type="submit" disabled={!dirty}>保存资料</Btn>
        </div>
      </footer>
    </form>
  );
}
