import {evidenceInput} from '../prospect-rules.ts';
import {
  DOSSIER_DIMENSIONS,
  EVIDENCE_SOURCES,
  type BatchGenerateOutreachResult,
  type CrmDecisions,
  type CrmFieldDiff,
  type DossierDimension,
  type DossierStatus,
  type EvidenceInput,
  type LeadDossier,
  type LeadSummary,
  type ProspectCrmDiff,
  type ProspectCrmField,
  type ProspectEvidence,
} from '../prospect-types.ts';
import type {BucketTone} from './prospecting-state.ts';

export interface DossierDimensionMeta {
  key: DossierDimension;
  label: string;
  hint: string;
}

export const DOSSIER_DIMENSION_META: readonly DossierDimensionMeta[] = [
  {key: 'company_identity', label: '企业主体', hint: '工商注册、官网域名与存续身份'},
  {key: 'product_fit', label: '产品匹配', hint: '主营品类与目标产品的相关性'},
  {key: 'direct_import_signal', label: '直接进口', hint: '提单、报关或公开贸易进口依据'},
  {key: 'contact_channel', label: '联系方式', hint: '可核实的公开采购邮箱或联系渠道'},
];

export interface DossierStatusMeta {
  status: DossierStatus;
  label: '已核' | '待核' | '冲突' | '未查到';
  tone: BucketTone;
}

export const DOSSIER_STATUS_META: Record<DossierStatus, DossierStatusMeta> = {
  verified: {status: 'verified', label: '已核', tone: 'ok'},
  pending: {status: 'pending', label: '待核', tone: 'warn'},
  conflict: {status: 'conflict', label: '冲突', tone: 'danger'},
  not_found: {status: 'not_found', label: '未查到', tone: 'muted'},
};

export function dossierDimensionLabel(key: DossierDimension): string {
  return DOSSIER_DIMENSION_META.find(item => item.key === key)?.label ?? key;
}

export function dossierStatusLabel(status: DossierStatus): '已核' | '待核' | '冲突' | '未查到' {
  return DOSSIER_STATUS_META[status].label;
}

export function dossierStatusTone(status: DossierStatus): BucketTone {
  return DOSSIER_STATUS_META[status].tone;
}

export function summarizeLeadDimensions(dimensions: Record<DossierDimension, DossierStatus>): {
  verified: number;
  pending: number;
  conflict: number;
  notFound: number;
  label: string;
} {
  let verified = 0;
  let pending = 0;
  let conflict = 0;
  let notFound = 0;
  for (const key of DOSSIER_DIMENSIONS) {
    const st = dimensions[key];
    if (st === 'verified') verified++;
    else if (st === 'pending') pending++;
    else if (st === 'conflict') conflict++;
    else notFound++;
  }
  const parts: string[] = [];
  if (verified > 0) parts.push(`${verified} 已核`);
  if (conflict > 0) parts.push(`${conflict} 冲突`);
  if (pending > 0) parts.push(`${pending} 待核`);
  if (notFound > 0) parts.push(`${notFound} 未查到`);
  return {verified, pending, conflict, notFound, label: parts.join(' · ') || '4 未查到'};
}

export type EvidenceSourceKind = (typeof EVIDENCE_SOURCES)[number];
export type EvidenceVerdict = EvidenceInput['verdict'];

export const EVIDENCE_SOURCE_OPTIONS: readonly {value: EvidenceSourceKind; label: string}[] = [
  {value: 'public_web', label: '公开网页'},
  {value: 'company_registry', label: '工商注册'},
  {value: 'trade_record', label: '贸易 / 提单记录'},
  {value: 'maps', label: 'Google Maps 官方核对'},
  {value: 'macro_trade_stats', label: '宏观贸易统计'},
  {value: 'optional_api', label: '专用 API'},
];

export const EVIDENCE_VERDICT_OPTIONS: readonly {
  value: EvidenceVerdict;
  label: string;
  tone: BucketTone;
}[] = [
  {value: 'supports', label: '支持核验', tone: 'ok'},
  {value: 'pending', label: '待进一步核实', tone: 'warn'},
  {value: 'contradicts', label: '存在矛盾 / 冲突', tone: 'danger'},
];

export function evidenceSourceLabel(kind: EvidenceSourceKind): string {
  return EVIDENCE_SOURCE_OPTIONS.find(item => item.value === kind)?.label ?? kind;
}

export function evidenceVerdictMeta(verdict: EvidenceVerdict): {label: string; tone: BucketTone} {
  const found = EVIDENCE_VERDICT_OPTIONS.find(item => item.value === verdict);
  return found ? {label: found.label, tone: found.tone} : {label: verdict, tone: 'muted'};
}

export interface EvidenceDraft {
  dimensionKey: DossierDimension;
  sourceKind: EvidenceSourceKind;
  verdict: EvidenceVerdict;
  url: string;
  excerpt: string;
  lineRef: string;
}

export const EMPTY_EVIDENCE_DRAFT: EvidenceDraft = {
  dimensionKey: 'company_identity',
  sourceKind: 'public_web',
  verdict: 'supports',
  url: '',
  excerpt: '',
  lineRef: '',
};

export function validateEvidenceDraft(
  draft: EvidenceDraft,
): {ok: true; input: EvidenceInput} | {ok: false; error: string} {
  try {
    const input = evidenceInput({
      dimensionKey: draft.dimensionKey,
      sourceKind: draft.sourceKind,
      verdict: draft.verdict,
      url: draft.url,
      excerpt: draft.excerpt,
      lineRef: draft.lineRef,
    });
    return {ok: true, input};
  } catch (err) {
    return {ok: false, error: err instanceof Error ? err.message : '请核对证据来源与摘录'};
  }
}

export function describeDimensionBasis(
  key: DossierDimension,
  status: DossierStatus,
  evidences: readonly ProspectEvidence[],
): string {
  const scoped = evidences.filter(e => e.dimensionKey === key);
  const active = scoped.filter(e => e.status === 'active');
  const revoked = scoped.filter(e => e.status === 'revoked');

  if (scoped.length === 0) return '暂无公开依据';
  if (active.length === 0 && revoked.length > 0) {
    return `${revoked.length} 条依据已撤销，需补查或恢复`;
  }
  if (status === 'conflict') {
    const contradicts = active.filter(e => e.verdict === 'contradicts').length;
    if (contradicts > 0) return `存在 ${contradicts} 条矛盾依据，需人工复核`;
    if (key === 'contact_channel') return '检测到多个不同联系邮箱，需确认主邮箱';
    return '依据存在冲突，需人工复核';
  }
  const latest = active[active.length - 1];
  const prefix = `${active.length} 条有效${revoked.length > 0 ? ` · ${revoked.length} 已撤销` : ''}`;
  if (!latest?.excerpt) return prefix;
  const snippet = latest.excerpt.length > 26 ? `${latest.excerpt.slice(0, 26)}…` : latest.excerpt;
  return `${prefix} · ${snippet}`;
}

export interface EvidenceCascadeNotice {
  action: 'revoke' | 'restore';
  evidenceId: string;
  dimensionKey: DossierDimension;
  fromStatus: DossierStatus;
  toStatus: DossierStatus;
  eligibilityChanged: boolean;
  eligibleAfter: boolean;
  message: string;
  tone: 'warn' | 'info';
}

export function describeEvidenceCascade(
  before: Pick<LeadDossier, 'dimensions' | 'outreachEligibility'>,
  after: Pick<LeadDossier, 'dimensions' | 'outreachEligibility'>,
  action: 'revoke' | 'restore',
  evidenceId: string,
  dimensionKey: DossierDimension,
): EvidenceCascadeNotice {
  const dimLabel = dossierDimensionLabel(dimensionKey);
  const fromStatus = before.dimensions[dimensionKey];
  const toStatus = after.dimensions[dimensionKey];
  const statusChanged = fromStatus !== toStatus;
  const eligibilityChanged = before.outreachEligibility.eligible !== after.outreachEligibility.eligible;

  const parts: string[] = [];
  if (action === 'revoke') {
    parts.push(`已撤销「${dimLabel}」证据`);
    if (statusChanged) {
      parts.push(`该维度已由「${dossierStatusLabel(fromStatus)}」回退为「${dossierStatusLabel(toStatus)}」`);
    }
    if (!after.outreachEligibility.eligible) {
      parts.push(
        eligibilityChanged
          ? `关联开发信定稿资格已失效（${after.outreachEligibility.reason ?? '背调未全部已核'}）`
          : `开发信定稿仍受阻（${after.outreachEligibility.reason ?? '背调未全部已核'}）`,
      );
    }
  } else {
    parts.push(`已恢复「${dimLabel}」证据`);
    if (statusChanged) {
      parts.push(`该维度已由「${dossierStatusLabel(fromStatus)}」更新为「${dossierStatusLabel(toStatus)}」`);
    }
    if (after.outreachEligibility.eligible) {
      parts.push('四维已全部核验，开发信定稿资格已恢复');
    } else if (after.outreachEligibility.reason) {
      parts.push(`当前仍待完善：${after.outreachEligibility.reason}`);
    }
  }

  return {
    action,
    evidenceId,
    dimensionKey,
    fromStatus,
    toStatus,
    eligibilityChanged,
    eligibleAfter: after.outreachEligibility.eligible,
    message: parts.join(' → '),
    tone: action === 'revoke' && (statusChanged || !after.outreachEligibility.eligible) ? 'warn' : 'info',
  };
}

export function mergeDossierIntoLeads(leads: readonly LeadSummary[], dossier: LeadDossier): LeadSummary[] {
  const {evidences: _evidences, ...summary} = dossier;
  const exists = leads.some(item => item.id === summary.id);
  if (!exists) return [summary, ...leads];
  return leads.map(item => (item.id === summary.id ? {...item,...summary} : item));
}

// Unsaved follow-up notes are keyed by lead id and kept outside the contact card, so a draft
// survives switching leads, closing the pane and switching tabs.
export type LeadNotesDraftStore = Readonly<Record<string, string>>;

type LeadNotesSource = Pick<LeadDossier, 'id' | 'notes'>;

let leadNotesDraftMemory: LeadNotesDraftStore = Object.freeze({});

export function readLeadNotesDraftMemory(): LeadNotesDraftStore {
  return leadNotesDraftMemory;
}

export function resetLeadNotesDraftMemory(): void {
  leadNotesDraftMemory = Object.freeze({});
}

export function nextLeadNotesDraftStore(
  store: LeadNotesDraftStore,
  lead: LeadNotesSource,
  value: string,
): LeadNotesDraftStore {
  if (value === (lead.notes ?? '')) {
    if (!(lead.id in store)) return store;
    const {[lead.id]: _saved, ...rest} = store;
    return rest;
  }
  return store[lead.id] === value ? store : {...store, [lead.id]: value};
}

/** Stores an unsaved draft (or drops it once it equals the saved notes) for the next mount. */
export function commitLeadNotesDraft(
  store: LeadNotesDraftStore,
  lead: LeadNotesSource,
  value: string,
): LeadNotesDraftStore {
  const next = nextLeadNotesDraftStore(store, lead, value);
  leadNotesDraftMemory = next;
  return next;
}

export function readLeadNotesDraft(store: LeadNotesDraftStore, lead: LeadNotesSource): string {
  return store[lead.id] ?? lead.notes ?? '';
}

export const CRM_FIELD_LABELS: Record<ProspectCrmField, string> = {
  name: '客户名称',
  email: '联系邮箱',
  note: '备注（官网 / 国家地区）',
};

export type CrmDiffCategoryKey = 'create_new' | 'link_existing' | 'fill_empty' | 'conflict_choice';

export interface CrmDiffCategoryMeta {
  key: CrmDiffCategoryKey;
  label: '新增' | '关联已有' | '补空字段' | '冲突需选';
  tone: BucketTone;
  hint: string;
}

export const CRM_DIFF_CATEGORIES: readonly CrmDiffCategoryMeta[] = [
  {key: 'create_new', label: '新增', tone: 'ok', hint: '作为新客户主档写入 CRM'},
  {key: 'link_existing', label: '关联已有', tone: 'info', hint: '与现有 CRM 客户值一致，直接关联'},
  {key: 'fill_empty', label: '补空字段', tone: 'muted', hint: '仅填充 CRM 空白项，不覆盖人工内容'},
  {key: 'conflict_choice', label: '冲突需选', tone: 'warn', hint: 'CRM 已有人工维护值，必须逐项拍板'},
];

export function groupCrmDiffFields(fields: readonly CrmFieldDiff[]): {
  groups: {meta: CrmDiffCategoryMeta; items: CrmFieldDiff[]}[];
  unchanged: CrmFieldDiff[];
} {
  const groups = CRM_DIFF_CATEGORIES.map(meta => ({
    meta,
    items: fields.filter(f => f.action === meta.key),
  })).filter(group => group.items.length > 0);
  const unchanged = fields.filter(f => f.action === 'unchanged');
  return {groups, unchanged};
}

export function getConflictFields(diff: Pick<ProspectCrmDiff, 'fields'> | null): CrmFieldDiff[] {
  if (!diff) return [];
  return diff.fields.filter(field => field.action === 'conflict_choice');
}

export function hasUnresolvedConflicts(
  diff: Pick<ProspectCrmDiff, 'fields'> | null,
  decisions: CrmDecisions,
): boolean {
  const conflicts = getConflictFields(diff);
  return conflicts.some(item => {
    const choice = decisions[item.field];
    return choice !== 'keep_crm' && choice !== 'use_prospect';
  });
}

export interface ConvertCrmModalState {
  diff: ProspectCrmDiff | null;
  selectedTargetId: string | null;
  decisions: CrmDecisions;
  opId: string;
  staleConflict: boolean;
  conflictMessage: string;
}

export function createConvertOpId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `crm-conv-${crypto.randomUUID()}`;
  }
  return `crm-conv-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createInitialConvertModalState(opId = createConvertOpId()): ConvertCrmModalState {
  return {
    diff: null,
    selectedTargetId: null,
    decisions: {},
    opId,
    staleConflict: false,
    conflictMessage: '',
  };
}

export function applyPreviewResult(
  _prev: ConvertCrmModalState,
  diff: ProspectCrmDiff,
  nextOpId = createConvertOpId(),
): ConvertCrmModalState {
  return {
    diff,
    selectedTargetId: diff.requiresTargetSelection ? null : diff.targetCustomerId,
    decisions: {},
    opId: nextOpId,
    staleConflict: false,
    conflictMessage: '',
  };
}

export function applyDecisionSelection(
  prev: ConvertCrmModalState,
  field: ProspectCrmField,
  choice: 'keep_crm' | 'use_prospect',
): ConvertCrmModalState {
  return {
    ...prev,
    decisions: {...prev.decisions, [field]: choice},
  };
}

export function applyConvertConflict(
  prev: ConvertCrmModalState,
  message: string,
): ConvertCrmModalState {
  return {
    ...prev,
    staleConflict: true,
    conflictMessage: message || '客户资料刚刚有变化，请重新生成预览并确认',
  };
}

export function canConfirmCrmConversion({
  state,
  loading,
  submitting,
}: {
  state: ConvertCrmModalState;
  loading: boolean;
  submitting: boolean;
}): boolean {
  if (loading || submitting || state.staleConflict || !state.diff) return false;
  if (state.diff.requiresTargetSelection) return false;
  return !hasUnresolvedConflicts(state.diff, state.decisions);
}

export function convertConfirmBlockReason(state: ConvertCrmModalState): string | null {
  if (!state.diff) return null;
  if (state.staleConflict) return '客户资料已变化，请先重新生成预览';
  if (state.diff.requiresTargetSelection) return '请先选择要关联的已有 CRM 客户';
  if (hasUnresolvedConflicts(state.diff, state.decisions)) {
    const remaining = getConflictFields(state.diff).filter(item => {
      const choice = state.decisions[item.field];
      return choice !== 'keep_crm' && choice !== 'use_prospect';
    }).length;
    return `还有 ${remaining} 项冲突字段未拍板`;
  }
  return null;
}

export const SCREENING_STATUS_LABELS = {
  none:'未生成',internal_draft:'草稿',ready_for_manual_send:'待手工发送',ready_to_send:'待发送',
  sending:'发送中',sent:'已发送',manually_sent:'已手工发送',send_failed:'发送失败',invalidated:'已失效',
} satisfies Record<NonNullable<LeadSummary['outreachStatus']> | 'none',string>;

export function summarizeGeneration(result: BatchGenerateOutreachResult, leads: readonly LeadSummary[]) {
  const names = new Map(leads.map(l => [l.id,l.companyName]));
  const ready = result.items.filter(i => i.ok && i.draft?.leadId === i.leadId);
  const failed = result.items.filter(i => !ready.includes(i)).map(i => ({
    leadId:i.leadId, name:names.get(i.leadId) ?? '未知企业', reason:i.error || '未生成草稿',
  }));
  const retained = ready.filter(i => i.generation === 'existing').length;
  const templates = ready.filter(i => i.generation === 'template').length;
  const summary = [`新生成 ${ready.length-retained} 封`,templates && `其中模板草稿 ${templates} 封`,
    retained && `保留原稿 ${retained} 封`,failed.length && `失败 ${failed.length} 家`].filter(Boolean).join(' · ');
  return {firstLeadId:ready[0]?.leadId,summary,failed};
}

export type GenerationSummary = ReturnType<typeof summarizeGeneration>;
