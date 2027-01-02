import {useEffect, useState, type FormEvent} from 'react';
import {isValidOutreachEmail, officialMapsUrl} from '../prospect-rules';
import {
  DOSSIER_DIMENSIONS,
  PROSPECT_ADDRESS_KINDS,
  type DossierDimension,
  type EvidenceInput,
  type LeadSummary,
  type LeadUpdateInput,
  type ProspectAddress,
  type ProspectAddressKind,
  type ProspectContact,
  type ProspectMapsVerdict,
} from '../prospect-types';
import {Modal} from '../shared/ui';
import {
  EMPTY_EVIDENCE_DRAFT,
  EVIDENCE_SOURCE_OPTIONS,
  EVIDENCE_VERDICT_OPTIONS,
  dossierDimensionLabel,
  validateEvidenceDraft,
  type EvidenceDraft,
} from './dossier-state';
import {LinearCopyIcon, LinearExpandOutIcon} from './ProspectingIcons';
import {
  ADDRESS_KIND_LABELS,
  MAPS_VERDICT_META,
  createLocalItemId,
  effectiveLeadAddresses,
  effectiveLeadContacts,
} from './prospecting-b1-state';

export type VerifyModalState =
  | {kind: 'maps'; addressId: string; mapsUrl: string; openError: string}
  | {kind: 'address'; addressId: string | 'new'}
  | {kind: 'contact'; contactId: string | 'new'}
  | {kind: 'notes'}
  | {kind: 'evidence'; dimensionKey: DossierDimension}
  | {kind: 'incomplete'; missing: string[]}
  | null;

export function ProspectingVerifyModals({
  modal,
  lead,
  saving,
  externalError,
  onClose,
  onSaveLeadPatch,
  onAddEvidence,
  onShowProofTab,
  onDeferLead,
  onNotify,
}: {
  modal: VerifyModalState;
  lead: LeadSummary | null;
  saving: boolean;
  externalError: string;
  onClose: () => void;
  onSaveLeadPatch: (leadId: string, patch: LeadUpdateInput, successMsg: string) => Promise<boolean>;
  onAddEvidence: (leadId: string, input: EvidenceInput) => Promise<boolean>;
  onShowProofTab: () => void;
  onDeferLead: () => Promise<void>;
  onNotify: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}) {
  const [localError, setLocalError] = useState('');

  const [mapsVerdictDraft, setMapsVerdictDraft] = useState<ProspectMapsVerdict>('verified');
  const [mapsNoteDraft, setMapsNoteDraft] = useState('');
  const [mapsLinkDraft, setMapsLinkDraft] = useState('');

  const [addrKindDraft, setAddrKindDraft] = useState<ProspectAddressKind>('operating');
  const [addrTextDraft, setAddrTextDraft] = useState('');
  const [addrCountryDraft, setAddrCountryDraft] = useState('');
  const [addrSourceDraft, setAddrSourceDraft] = useState('');

  const [contactNameDraft, setContactNameDraft] = useState('');
  const [contactTitleDraft, setContactTitleDraft] = useState('');
  const [contactEmailDraft, setContactEmailDraft] = useState('');
  const [contactPhoneDraft, setContactPhoneDraft] = useState('');
  const [contactWaDraft, setContactWaDraft] = useState('');
  const [contactNoteDraft, setContactNoteDraft] = useState('');
  const [contactPrimaryDraft, setContactPrimaryDraft] = useState(false);

  const [notesDraft, setNotesDraft] = useState('');
  const [evidenceDraft, setEvidenceDraft] = useState<EvidenceDraft>(EMPTY_EVIDENCE_DRAFT);

  useEffect(() => {
    setLocalError('');
    if (!modal || !lead) return;
    if (modal.kind === 'maps') {
      const addr = effectiveLeadAddresses(lead).find(item => item.id === modal.addressId);
      setMapsVerdictDraft(addr?.mapsVerdict && addr.mapsVerdict !== 'unverified' ? addr.mapsVerdict : 'verified');
      setMapsNoteDraft(addr?.mapsNote ?? '');
      setMapsLinkDraft(addr?.mapsUrl ?? '');
    } else if (modal.kind === 'address') {
      const existing = modal.addressId === 'new'
        ? null
        : effectiveLeadAddresses(lead).find(item => item.id === modal.addressId) ?? null;
      setAddrKindDraft(existing?.kind ?? 'operating');
      setAddrTextDraft(existing?.address ?? '');
      setAddrCountryDraft(existing?.country ?? lead.country ?? '');
      setAddrSourceDraft(existing?.sourceUrl ?? '');
    } else if (modal.kind === 'contact') {
      const existing = modal.contactId === 'new'
        ? null
        : effectiveLeadContacts(lead).find(item => item.id === modal.contactId) ?? null;
      setContactNameDraft(existing?.name ?? '');
      setContactTitleDraft(existing?.title ?? '');
      setContactEmailDraft(existing?.email ?? '');
      setContactPhoneDraft(existing?.phone ?? '');
      setContactWaDraft(existing?.whatsapp ?? '');
      setContactNoteDraft(existing?.note ?? '');
      setContactPrimaryDraft(Boolean(existing?.isPrimary ?? effectiveLeadContacts(lead).length === 0));
    } else if (modal.kind === 'notes') {
      setNotesDraft(lead.notes ?? '');
    } else if (modal.kind === 'evidence') {
      setEvidenceDraft({...EMPTY_EVIDENCE_DRAFT, dimensionKey: modal.dimensionKey});
    }
  }, [modal, lead]);

  if (!modal || !lead) return null;
  const displayError = localError || externalError;

  async function submitMaps(e: FormEvent) {
    e.preventDefault();
    if (!lead || modal?.kind !== 'maps') return;
    const link = mapsLinkDraft.trim();
    if (link && !officialMapsUrl(link)) {
      setLocalError('请填写官方 Google Maps 链接，或留空');
      return;
    }
    if (mapsVerdictDraft === 'mismatch' && !mapsNoteDraft.trim()) {
      setLocalError('地址不相符时请简述差异原因，便于后续核实');
      return;
    }
    const nextAddresses = effectiveLeadAddresses(lead).map(item =>
      item.id === modal.addressId
        ? {
            ...item,
            mapsVerdict: mapsVerdictDraft,
            mapsNote: mapsNoteDraft.trim(),
            mapsUrl: link || undefined,
            mapsReviewedAt: new Date().toISOString(),
          }
        : item,
    );
    const ok = await onSaveLeadPatch(lead.id, {addresses: nextAddresses}, '已保存地址核对结论');
    if (ok) onClose();
  }

  async function submitAddress(e: FormEvent) {
    e.preventDefault();
    if (!lead || modal?.kind !== 'address') return;
    const cleanAddr = addrTextDraft.trim();
    if (!cleanAddr) {
      setLocalError('请填写详细地址');
      return;
    }
    const existing = effectiveLeadAddresses(lead);
    if (modal.addressId === 'new' && existing.length >= 10) {
      setLocalError('每家企业最多保存 10 条地址');
      return;
    }
    let nextAddresses: ProspectAddress[];
    if (modal.addressId === 'new') {
      nextAddresses = [
        ...existing,
        {
          id: createLocalItemId('addr'),
          kind: addrKindDraft,
          address: cleanAddr,
          country: addrCountryDraft.trim() || undefined,
          sourceUrl: addrSourceDraft.trim() || undefined,
          mapsVerdict: 'unverified',
        },
      ];
    } else {
      nextAddresses = existing.map(item => {
        if (item.id !== modal.addressId) return item;
        const changedText = item.address !== cleanAddr;
        return {
          ...item,
          kind: addrKindDraft,
          address: cleanAddr,
          country: addrCountryDraft.trim() || undefined,
          sourceUrl: addrSourceDraft.trim() || undefined,
          mapsVerdict: changedText ? 'unverified' : item.mapsVerdict,
          mapsNote: changedText ? '' : item.mapsNote,
        };
      });
    }
    const ok = await onSaveLeadPatch(lead.id, {addresses: nextAddresses}, '已保存企业地址');
    if (ok) onClose();
  }

  async function submitContact(e: FormEvent) {
    e.preventDefault();
    if (!lead || modal?.kind !== 'contact') return;
    const name = contactNameDraft.trim();
    const email = contactEmailDraft.trim().toLowerCase();
    if (!name) {
      setLocalError('请填写联系人姓名');
      return;
    }
    if (email && !isValidOutreachEmail(email)) {
      setLocalError('请检查工作邮箱格式');
      return;
    }
    const existing = effectiveLeadContacts(lead);
    const isSyntheticOnly = !Array.isArray(lead.contacts) || lead.contacts.length === 0;
    const baseList = isSyntheticOnly && modal.contactId !== 'new' ? [] : existing;
    if (modal.contactId === 'new' && baseList.length >= 10) {
      setLocalError('每家企业最多保存 10 位联系人');
      return;
    }
    const nextItem: ProspectContact = {
      id: modal.contactId === 'new' || isSyntheticOnly ? createLocalItemId('contact') : modal.contactId,
      name,
      title: contactTitleDraft.trim(),
      email,
      phone: contactPhoneDraft.trim(),
      whatsapp: contactWaDraft.trim(),
      note: contactNoteDraft.trim(),
      isPrimary: contactPrimaryDraft,
    };
    const merged =
      modal.contactId === 'new' || isSyntheticOnly
        ? [...baseList, nextItem]
        : baseList.map(item => (item.id === modal.contactId ? nextItem : item));
    const normalized = merged.map(item =>
      nextItem.isPrimary ? {...item, isPrimary: item.id === nextItem.id} : item,
    );
    const ok = await onSaveLeadPatch(lead.id, {contacts: normalized}, '已保存联系人资料');
    if (ok) onClose();
  }

  async function submitNotes(e: FormEvent) {
    e.preventDefault();
    if (!lead) return;
    const ok = await onSaveLeadPatch(lead.id, {notes: notesDraft.trim()}, '已更新核验备注');
    if (ok) onClose();
  }

  async function submitEvidence(e: FormEvent) {
    e.preventDefault();
    if (!lead) return;
    const parsed = validateEvidenceDraft(evidenceDraft);
    if (!parsed.ok) {
      setLocalError(parsed.error);
      return;
    }
    const ok = await onAddEvidence(lead.id, parsed.input);
    if (ok) onClose();
  }

  if (modal.kind === 'maps') {
    return (
      <Modal
        title="Google Maps · 人工核址"
        subtitle={`${lead.companyName} · 桌面端通过 Vela Browser 打开，主窗口保持当前企业`}
        onClose={onClose}
        closeDisabled={saving}
      >
        <form className="p-modal-form" onSubmit={e => void submitMaps(e)}>
          {modal.openError && <div className="p-note is-warn" role="alert">{modal.openError}</div>}
          <div className="p-map-box">
            <div className="p-between">
              <a href={modal.mapsUrl} target="_blank" rel="noopener noreferrer" className="p-open-map">
                <LinearExpandOutIcon size={14}/>
                <span>外部浏览器打开 Google Maps</span>
              </a>
              <button
                type="button"
                className="p-btn"
                onClick={() => {
                  void navigator.clipboard?.writeText(modal.mapsUrl).then(
                    () => onNotify('已复制 Google Maps 链接', 'info'),
                    () => onNotify('请手动复制输入框内的链接', 'info'),
                  );
                }}
              >
                <LinearCopyIcon size={14}/>
                <span>复制链接</span>
              </button>
            </div>
            <input
              type="url"
              readOnly
              spellCheck={false}
              value={modal.mapsUrl}
              aria-label="Google Maps 搜索链接"
              className="p-maps-url-input"
            />
          </div>
          <div className="p-note">
            严禁自动抓取 Maps，地图结果仅核验经营/注册地址，不单独充当直接进口信号。
          </div>
          <fieldset className="p-radio-fieldset">
            <legend>这处地址与地图结果相符吗？</legend>
            <div className="p-radio-list">
              {(['verified', 'mismatch', 'uncertain', 'unverified'] as const).map(verdict => (
                <label key={verdict} className="p-radio-opt">
                  <input
                    type="radio"
                    name="mapsVerdict"
                    value={verdict}
                    checked={mapsVerdictDraft === verdict}
                    onChange={() => setMapsVerdictDraft(verdict)}
                  />
                  <span>{MAPS_VERDICT_META[verdict].label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="p-block-label">
            <span>核对说明</span>
            <input
              value={mapsNoteDraft}
              onChange={e => setMapsNoteDraft(e.target.value)}
              placeholder="如门牌不同、仅查到仓库或实景相符…"
              maxLength={1000}
              autoComplete="off"
            />
          </label>
          <label className="p-block-label">
            <span>官方 Google Maps 地点链接（选填）</span>
            <input
              type="url"
              spellCheck={false}
              value={mapsLinkDraft}
              onChange={e => setMapsLinkDraft(e.target.value)}
              placeholder="https://www.google.com/maps/place/…"
              maxLength={2048}
              autoComplete="off"
            />
          </label>
          {displayError && <p className="p-form-error" role="alert">{displayError}</p>}
          <div className="p-modal-foot">
            <button type="button" className="p-btn" onClick={onClose} disabled={saving}>取消</button>
            <button type="submit" className="p-btn-primary" disabled={saving}>
              {saving ? '保存中…' : '保存核址结果'}
            </button>
          </div>
        </form>
      </Modal>
    );
  }

  if (modal.kind === 'address') {
    return (
      <Modal
        title={modal.addressId === 'new' ? '新增企业地址' : '编辑企业地址'}
        onClose={onClose}
        closeDisabled={saving}
      >
        <form className="p-modal-form" onSubmit={e => void submitAddress(e)}>
          <label className="p-block-label">
            <span>地址类型</span>
            <select value={addrKindDraft} onChange={e => setAddrKindDraft(e.target.value as ProspectAddressKind)}>
              {PROSPECT_ADDRESS_KINDS.map(kind => (
                <option key={kind} value={kind}>{ADDRESS_KIND_LABELS[kind]}</option>
              ))}
            </select>
          </label>
          <label className="p-block-label">
            <span>详细地址</span>
            <input
              value={addrTextDraft}
              onChange={e => setAddrTextDraft(e.target.value)}
              placeholder="街道、门牌、城市、邮编…"
              maxLength={400}
              autoComplete="off"
            />
          </label>
          <label className="p-block-label">
            <span>国家 / 地区（选填）</span>
            <input
              value={addrCountryDraft}
              onChange={e => setAddrCountryDraft(e.target.value)}
              placeholder="例如：泰国、越南…"
              maxLength={160}
              autoComplete="off"
            />
          </label>
          <label className="p-block-label">
            <span>公开来源链接（选填）</span>
            <input
              type="url"
              spellCheck={false}
              value={addrSourceDraft}
              onChange={e => setAddrSourceDraft(e.target.value)}
              placeholder="https://company.example/contact…"
              maxLength={2048}
              autoComplete="off"
            />
          </label>
          {displayError && <p className="p-form-error" role="alert">{displayError}</p>}
          <div className="p-modal-foot">
            <button type="button" className="p-btn" onClick={onClose} disabled={saving}>取消</button>
            <button type="submit" className="p-btn-primary" disabled={saving}>
              {saving ? '保存中…' : '保存地址'}
            </button>
          </div>
        </form>
      </Modal>
    );
  }

  if (modal.kind === 'contact') {
    return (
      <Modal
        title={modal.contactId === 'new' ? '添加联系人' : '编辑联系人'}
        onClose={onClose}
        closeDisabled={saving}
      >
        <form className="p-modal-form" onSubmit={e => void submitContact(e)}>
          <label className="p-block-label">
            <span>姓名</span>
            <input value={contactNameDraft} onChange={e => setContactNameDraft(e.target.value)} placeholder="例如：Anan Chai…" maxLength={120} autoComplete="off"/>
          </label>
          <label className="p-block-label">
            <span>职位 / 采购角色</span>
            <input value={contactTitleDraft} onChange={e => setContactTitleDraft(e.target.value)} placeholder="例如：采购经理、供应链主管…" maxLength={160} autoComplete="off"/>
          </label>
          <label className="p-block-label">
            <span>工作邮箱</span>
            <input type="email" spellCheck={false} value={contactEmailDraft} onChange={e => setContactEmailDraft(e.target.value)} placeholder="purchasing@company.example…" maxLength={320} autoComplete="off"/>
          </label>
          <label className="p-block-label">
            <span>直线电话</span>
            <input type="tel" value={contactPhoneDraft} onChange={e => setContactPhoneDraft(e.target.value)} placeholder="+66 2 …" maxLength={64} autoComplete="off"/>
          </label>
          <label className="p-block-label">
            <span>WhatsApp</span>
            <input type="tel" value={contactWaDraft} onChange={e => setContactWaDraft(e.target.value)} placeholder="+66 …" maxLength={64} autoComplete="off"/>
          </label>
          <label className="p-block-label">
            <span>来源备注</span>
            <input value={contactNoteDraft} onChange={e => setContactNoteDraft(e.target.value)} placeholder="官网联系页、展会名片…" maxLength={1000} autoComplete="off"/>
          </label>
          <label className="p-check">
            <input type="checkbox" checked={contactPrimaryDraft} onChange={e => setContactPrimaryDraft(e.target.checked)}/>
            <span>设为主要联系人（同步顶层默认收件人）</span>
          </label>
          {displayError && <p className="p-form-error" role="alert">{displayError}</p>}
          <div className="p-modal-foot">
            <button type="button" className="p-btn" onClick={onClose} disabled={saving}>取消</button>
            <button type="submit" className="p-btn-primary" disabled={saving}>
              {saving ? '保存中…' : '保存联系人'}
            </button>
          </div>
        </form>
      </Modal>
    );
  }

  if (modal.kind === 'notes') {
    return (
      <Modal title="核验备注" onClose={onClose} closeDisabled={saving}>
        <form className="p-modal-form" onSubmit={e => void submitNotes(e)}>
          <label className="p-block-label">
            <span>备注内容</span>
            <textarea rows={4} value={notesDraft} onChange={e => setNotesDraft(e.target.value)} placeholder="记录待复查事项或背景判断…" maxLength={4000}/>
          </label>
          {displayError && <p className="p-form-error" role="alert">{displayError}</p>}
          <div className="p-modal-foot">
            <button type="button" className="p-btn" onClick={onClose} disabled={saving}>取消</button>
            <button type="submit" className="p-btn-primary" disabled={saving}>
              {saving ? '保存中…' : '保存备注'}
            </button>
          </div>
        </form>
      </Modal>
    );
  }

  if (modal.kind === 'evidence') {
    return (
      <Modal title="补充背调证据" onClose={onClose} closeDisabled={saving}>
        <form className="p-modal-form" onSubmit={e => void submitEvidence(e)}>
          <label className="p-block-label">
            <span>核验维度</span>
            <select
              value={evidenceDraft.dimensionKey}
              onChange={e => setEvidenceDraft(prev => ({...prev, dimensionKey: e.target.value as DossierDimension}))}
            >
              {DOSSIER_DIMENSIONS.map(dim => (
                <option key={dim} value={dim}>{dossierDimensionLabel(dim)}</option>
              ))}
            </select>
          </label>
          <label className="p-block-label">
            <span>证据来源</span>
            <select
              value={evidenceDraft.sourceKind}
              onChange={e => setEvidenceDraft(prev => ({...prev, sourceKind: e.target.value as EvidenceDraft['sourceKind']}))}
            >
              {EVIDENCE_SOURCE_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>
          <label className="p-block-label">
            <span>结论</span>
            <select
              value={evidenceDraft.verdict}
              onChange={e => setEvidenceDraft(prev => ({...prev, verdict: e.target.value as EvidenceDraft['verdict']}))}
            >
              {EVIDENCE_VERDICT_OPTIONS.map(opt => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>
          <label className="p-block-label">
            <span>公开来源链接</span>
            <input type="url" spellCheck={false} value={evidenceDraft.url} onChange={e => setEvidenceDraft(prev => ({...prev, url: e.target.value}))} placeholder="https://…" autoComplete="off"/>
          </label>
          <label className="p-block-label">
            <span>来源摘录</span>
            <textarea rows={3} value={evidenceDraft.excerpt} onChange={e => setEvidenceDraft(prev => ({...prev, excerpt: e.target.value}))} placeholder="粘贴网页原文摘录或核对结论…"/>
          </label>
          <label className="p-block-label">
            <span>出处位置（选填）</span>
            <input value={evidenceDraft.lineRef} onChange={e => setEvidenceDraft(prev => ({...prev, lineRef: e.target.value}))} placeholder="例如：官网联系页 / 提单摘要…" autoComplete="off"/>
          </label>
          {displayError && <p className="p-form-error" role="alert">{displayError}</p>}
          <div className="p-modal-foot">
            <button type="button" className="p-btn" onClick={onClose} disabled={saving}>取消</button>
            <button type="submit" className="p-btn-primary" disabled={saving}>
              {saving ? '保存中…' : '保存证据'}
            </button>
          </div>
        </form>
      </Modal>
    );
  }

  return (
    <Modal title="还有资料需要核对" onClose={onClose} closeDisabled={saving}>
      <div className="p-modal-form">
        <div className="p-kv"><small>当前企业</small><span>{lead.companyName}</span></div>
        <div className="p-kv"><small>未完成项</small><span>{modal.missing.join('、')}</span></div>
        <div className="p-note">
          可以先暂存至「待补资料」并切到下一家，或前往「核验证据」补充未完成项。
        </div>
        <div className="p-modal-foot">
          <button
            type="button"
            className="p-link"
            onClick={() => {
              onClose();
              onShowProofTab();
            }}
          >
            查看证据
          </button>
          <button type="button" className="p-btn" onClick={onClose}>继续编辑</button>
          <button
            type="button"
            className="p-btn-primary"
            disabled={saving}
            onClick={async () => {
              onClose();
              await onDeferLead();
            }}
          >
            暂存并下一家
          </button>
        </div>
      </div>
    </Modal>
  );
}
