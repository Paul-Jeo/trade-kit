import {isValidOutreachEmail} from '../prospect-rules.ts';
import type {
  LeadSummary,
  OutreachFields,
  OutreachGate,
  OutreachGateCode,
  ProspectOutreachDraft,
  SaveOutreachDraftInput,
} from '../prospect-types.ts';
import {ProspectingRequestError} from '../shared/prospecting-client.ts';
import type {BucketTone} from './prospecting-state.ts';

export interface OutreachGateMeta {
  code: OutreachGateCode;
  label: string;
}

export const OUTREACH_GATE_LABELS: Record<OutreachGateCode, string> = {
  dnc: '永久禁联名单',
  historical_bounce: '历史硬退信',
  unsubscribed_or_refused: '历史退订 / 拒联',
  sender_company_mismatch: '发件公司一致性',
  dossier_not_eligible: '背调四维与证据有效',
  evidence_revoked: '背调四维与证据有效',
  over_commitment: '价格与交期承诺红线',
  unresolved_placeholder: '占位符与材料齐备',
  missing_recipient_or_email: '收件身份与联系邮箱',
};

export function outreachGateLabel(code: OutreachGateCode): string {
  return OUTREACH_GATE_LABELS[code] ?? code;
}

export function extractOutreachErrorGates(error: unknown): OutreachGate[] | null {
  if (error instanceof ProspectingRequestError && Array.isArray(error.gates) && error.gates.length > 0) {
    return error.gates;
  }
  if (
    error &&
    typeof error === 'object' &&
    'gates' in error &&
    Array.isArray((error as {gates?: unknown}).gates) &&
    (error as {gates: unknown[]}).gates.length > 0
  ) {
    return (error as {gates: OutreachGate[]}).gates;
  }
  return null;
}

export interface OutreachGateSummary {
  total: number;
  passed: number;
  blocked: number;
  allPassed: boolean;
  blockers: OutreachGate[];
  missingContactBlocked: boolean;
  onlyMissingContactBlocked: boolean;
}

export function summarizeOutreachGates(gates: readonly OutreachGate[]): OutreachGateSummary {
  const blockers = gates.filter(g => g.status === 'blocked');
  const passed = gates.length - blockers.length;
  const missingContactBlocked = blockers.some(g => g.code === 'missing_recipient_or_email');
  const onlyMissingContactBlocked =
    blockers.length === 1 && blockers[0].code === 'missing_recipient_or_email';
  return {
    total: gates.length,
    passed,
    blocked: blockers.length,
    allPassed: gates.length > 0 && blockers.length === 0,
    blockers,
    missingContactBlocked,
    onlyMissingContactBlocked,
  };
}

export function applyLiveCompanyAndContactOverlay(
  serverGates: readonly OutreachGate[],
  form: OutreachFields,
  currentCompanyId?: string,
  leadDnc?: boolean,
): OutreachGate[] {
  const email = form.recipientEmail.trim();
  const name = form.recipientName.trim();
  const validEmail = isValidOutreachEmail(email);
  const companyMismatch =
    Boolean(currentCompanyId) && (!form.senderCompanyId || form.senderCompanyId !== currentCompanyId);

  return serverGates.map(gate => {
    if (gate.code === 'dnc' && leadDnc) {
      return {
        ...gate,
        status: 'blocked',
        reason: '已永久禁联，不能继续联系',
      };
    }
    if (gate.code === 'sender_company_mismatch' && companyMismatch) {
      return {
        ...gate,
        status: 'blocked',
        reason: '当前发件公司与草稿落款不一致，请核对发件公司并保存内部草稿',
      };
    }
    if (gate.code === 'missing_recipient_or_email' && (!name || !validEmail)) {
      return {
        ...gate,
        status: 'blocked',
        reason: '请填写收件人和已核实的联系邮箱，目前只能保存内部草稿',
      };
    }
    return gate;
  });
}

export function outreachStatusMeta(
  status: ProspectOutreachDraft['status'],
  gates: readonly OutreachGate[],
): {label: string; tone: BucketTone} {
  if (status === 'manually_sent') {
    return {label: '已登记手工联系', tone: 'info'};
  }
  if (status === 'invalidated') {
    return {label: '草稿已失效', tone: 'danger'};
  }
  const summary = summarizeOutreachGates(gates);
  if (status === 'ready_for_manual_send') {
    return summary.allPassed
      ? {label: '已定稿 · 待手工发送', tone: 'ok'}
      : {label: `门禁有变动（${summary.blocked} 项阻断）`, tone: 'danger'};
  }
  if (summary.allPassed) {
    return {label: '门禁已通过 · 可定稿', tone: 'ok'};
  }
  if (summary.onlyMissingContactBlocked) {
    return {label: '内部草稿（缺收件信息）', tone: 'muted'};
  }
  return {label: `内部草稿（${summary.blocked} 项阻断）`, tone: 'warn'};
}

export interface OutreachEditorForm {
  senderCompanyId: string;
  recipientName: string;
  recipientEmail: string;
  editedSubject: string;
  editedBody: string;
}

export function emptyOutreachEditorForm(companyId: string): OutreachEditorForm {
  return {
    senderCompanyId: companyId,
    recipientName: '',
    recipientEmail: '',
    editedSubject: '',
    editedBody: '',
  };
}

export function draftToEditorForm(
  draft: ProspectOutreachDraft,
  fallbackCompanyId: string,
): OutreachEditorForm {
  return {
    senderCompanyId: draft.senderCompanyId || fallbackCompanyId,
    recipientName: draft.recipientName,
    recipientEmail: draft.recipientEmail,
    editedSubject: draft.editedSubject,
    editedBody: draft.editedBody,
  };
}

export function isOutreachLeadReady({
  selectedLeadId,
  loadedLeadId,
  draft,
  draftLoading,
  draftError,
}: {
  selectedLeadId: string | null;
  loadedLeadId: string | null;
  draft: ProspectOutreachDraft | null;
  draftLoading: boolean;
  draftError: string;
}): boolean {
  if (!selectedLeadId || draftLoading || Boolean(draftError)) return false;
  if (loadedLeadId !== selectedLeadId) return false;
  if (draft && (draft.leadId !== selectedLeadId || draft.lead.id !== selectedLeadId)) return false;
  return true;
}

export function isCurrentOutreachResponse({
  leadId,
  activeLeadId,
  seq,
  latestSeq,
}: {
  leadId: string;
  activeLeadId: string | null;
  seq: number;
  latestSeq: number;
}): boolean {
  return activeLeadId === leadId && seq === latestSeq;
}

export function resolveOutreachSelectedLeadId({
  listLoaded,
  sidebarItems,
  selectedLeadId,
  requestedLeadId,
}: {
  listLoaded: boolean;
  sidebarItems: readonly OutreachSidebarItem[];
  selectedLeadId: string | null;
  requestedLeadId: string | null;
}): string | null {
  if (!listLoaded) {
    return requestedLeadId ?? selectedLeadId;
  }
  if (sidebarItems.length === 0) {
    return null;
  }
  if (requestedLeadId && sidebarItems.some(item => item.lead.id === requestedLeadId)) {
    return requestedLeadId;
  }
  if (selectedLeadId && sidebarItems.some(item => item.lead.id === selectedLeadId)) {
    return selectedLeadId;
  }
  return sidebarItems[0].lead.id;
}

export function applyRemoteOutreachRefresh({
  currentDraft,
  currentForm,
  remoteDraft,
  fallbackCompanyId,
}: {
  currentDraft: ProspectOutreachDraft | null;
  currentForm: OutreachEditorForm;
  remoteDraft: ProspectOutreachDraft | null;
  fallbackCompanyId: string;
}): {
  draft: ProspectOutreachDraft | null;
  form: OutreachEditorForm;
  preservedLocalEdits: boolean;
} {
  if (!remoteDraft) {
    return {
      draft: null,
      form: emptyOutreachEditorForm(fallbackCompanyId),
      preservedLocalEdits: false,
    };
  }
  if (isOutreachFormDirty(currentDraft, currentForm)) {
    return {
      draft: remoteDraft,
      form: currentForm,
      preservedLocalEdits: true,
    };
  }
  return {
    draft: remoteDraft,
    form: draftToEditorForm(remoteDraft, fallbackCompanyId),
    preservedLocalEdits: false,
  };
}

export function buildCreateInitialDraftInput(currentCompanyId: string): SaveOutreachDraftInput {
  return {
    senderCompanyId: currentCompanyId,
    currentCompanyId,
    createOnly: true,
  };
}

export interface OutreachConflictState {
  leadId: string;
  remoteVersion: number;
  remoteStatus: ProspectOutreachDraft['status'];
  remoteStatusLabel: string;
  remoteUpdatedAt: string;
  canRetryWithLocalEdits: boolean;
}

export function buildOutreachConflictState(
  remoteDraft: ProspectOutreachDraft,
): OutreachConflictState {
  const statusMeta = outreachStatusMeta(remoteDraft.status, remoteDraft.gates);
  return {
    leadId: remoteDraft.leadId,
    remoteVersion: remoteDraft.version,
    remoteStatus: remoteDraft.status,
    remoteStatusLabel: statusMeta.label,
    remoteUpdatedAt: remoteDraft.updatedAt,
    canRetryWithLocalEdits: remoteDraft.status !== 'manually_sent' && !remoteDraft.lead.dnc,
  };
}

export function isOutreachFormDirty(
  draft: ProspectOutreachDraft | null,
  form: OutreachEditorForm,
): boolean {
  if (!draft) return false;
  return (
    form.senderCompanyId !== draft.senderCompanyId ||
    form.recipientName !== draft.recipientName ||
    form.recipientEmail.trim().toLowerCase() !== draft.recipientEmail.trim().toLowerCase() ||
    form.editedSubject !== draft.editedSubject ||
    form.editedBody !== draft.editedBody
  );
}

export function hasManualDraftEdits(
  draft: Pick<ProspectOutreachDraft, 'modelSubject' | 'modelBody'>,
  form: Pick<OutreachEditorForm, 'editedSubject' | 'editedBody'>,
): boolean {
  return draft.modelSubject !== form.editedSubject || draft.modelBody !== form.editedBody;
}

export function canSaveOutreachDraft({
  draft,
  busy,
  ready = true,
  selectedLeadId,
}: {
  draft: ProspectOutreachDraft | null;
  busy: boolean;
  ready?: boolean;
  selectedLeadId?: string | null;
}): boolean {
  if (!ready || !draft || busy) return false;
  if (selectedLeadId !== undefined && draft.leadId !== selectedLeadId) return false;
  if (draft.status === 'manually_sent') return false;
  if (draft.lead.dnc) return false;
  return true;
}

export function canFinalizeOutreachDraft({
  draft,
  form,
  gates,
  dirty,
  busy,
  ready = true,
  selectedLeadId,
}: {
  draft: ProspectOutreachDraft | null;
  form: OutreachEditorForm;
  gates: readonly OutreachGate[];
  dirty: boolean;
  busy: boolean;
  ready?: boolean;
  selectedLeadId?: string | null;
}): boolean {
  if (!ready || !draft || busy || dirty) return false;
  if (selectedLeadId !== undefined && draft.leadId !== selectedLeadId) return false;
  if (draft.status !== 'internal_draft') return false;
  if (draft.lead.dnc) return false;
  if (!form.recipientName.trim() || !form.recipientEmail.trim()) return false;
  return summarizeOutreachGates(gates).allPassed;
}

export function canMarkOutreachSent({
  draft,
  form,
  gates,
  dirty,
  busy,
  ready = true,
  selectedLeadId,
}: {
  draft: ProspectOutreachDraft | null;
  form: OutreachEditorForm;
  gates: readonly OutreachGate[];
  dirty: boolean;
  busy: boolean;
  ready?: boolean;
  selectedLeadId?: string | null;
}): boolean {
  if (!ready || !draft || busy || dirty) return false;
  if (selectedLeadId !== undefined && draft.leadId !== selectedLeadId) return false;
  if (draft.status !== 'ready_for_manual_send') return false;
  if (draft.lead.dnc) return false;
  if (!form.recipientName.trim() || !form.recipientEmail.trim()) return false;
  return summarizeOutreachGates(gates).allPassed;
}

export function outreachActionBlockHint({
  draft,
  gates,
  dirty,
}: {
  draft: ProspectOutreachDraft | null;
  gates: readonly OutreachGate[];
  dirty: boolean;
}): string | null {
  if (!draft) return null;
  if (draft.status === 'manually_sent') return '已登记手工联系，请前往「回信与跟进」查看 +3/+7 队列';
  if (draft.status === 'invalidated') {
    return draft.invalidatedReason ? `草稿已失效：${draft.invalidatedReason}` : '草稿已失效，请先修复阻断项';
  }
  const summary = summarizeOutreachGates(gates);
  if (dirty) return '当前有未保存修改，请先「保存内部草稿」刷新门禁后再定稿';
  if (!summary.allPassed) {
    if (summary.onlyMissingContactBlocked) {
      return '缺少收件人或已核实邮箱：可保存内部草稿，补齐后才可对外定稿';
    }
    const first = summary.blockers[0];
    return `${outreachGateLabel(first.code)}未通过（共 ${summary.blocked} 项阻断）`;
  }
  if (draft.status === 'internal_draft') {
    return '全部 8 项门禁已通过，请先点击「通过门禁并定稿」锁定定稿';
  }
  return '请在外部邮箱手工发出后，点击「登记为已手工联系」开启 +3/+7 跟进';
}

export function buildOutreachCopyText(subject: string, body: string): string {
  const cleanSubject = subject.trim();
  const cleanBody = body.trim();
  if (!cleanSubject) return cleanBody;
  if (!cleanBody) return `Subject: ${cleanSubject}`;
  return `Subject: ${cleanSubject}\n\n${cleanBody}`;
}

export function buildOutreachMailtoUrl(
  recipientEmail: string,
  subject: string,
  body: string,
): string | null {
  const email = recipientEmail.trim();
  if (!isValidOutreachEmail(email)) {
    return null;
  }
  const params: string[] = [];
  if (subject.trim()) params.push(`subject=${encodeURIComponent(subject.trim())}`);
  if (body.trim()) params.push(`body=${encodeURIComponent(body.trim())}`);
  return `mailto:${encodeURIComponent(email)}${params.length ? `?${params.join('&')}` : ''}`;
}

export interface DiffSegment {
  kind: 'same' | 'removed' | 'added';
  text: string;
}

const MAX_DIFF_TOKENS = 240;

function tokenizeForInlineDiff(text: string): string[] {
  return text.match(/\s+|[\p{L}\p{N}_-]+|[^\s\p{L}\p{N}_-]/gu) ?? [];
}

function mergeAdjacentSegments(segments: DiffSegment[]): DiffSegment[] {
  const out: DiffSegment[] = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const prev = out[out.length - 1];
    if (prev && prev.kind === seg.kind) {
      prev.text += seg.text;
    } else {
      out.push({...seg});
    }
  }
  return out;
}

export function computeInlineDiff(original: string, edited: string): DiffSegment[] {
  if (original === edited) {
    return original ? [{kind: 'same', text: original}] : [];
  }
  const a = tokenizeForInlineDiff(original);
  const b = tokenizeForInlineDiff(edited);

  if (a.length > MAX_DIFF_TOKENS || b.length > MAX_DIFF_TOKENS) {
    return mergeAdjacentSegments([
      ...(original ? [{kind: 'removed' as const, text: original}] : []),
      ...(edited ? [{kind: 'added' as const, text: edited}] : []),
    ]);
  }

  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({length: m + 1}, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const segments: DiffSegment[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      segments.push({kind: 'same', text: a[i]});
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      segments.push({kind: 'removed', text: a[i]});
      i++;
    } else {
      segments.push({kind: 'added', text: b[j]});
      j++;
    }
  }
  while (i < m) {
    segments.push({kind: 'removed', text: a[i++]});
  }
  while (j < n) {
    segments.push({kind: 'added', text: b[j++]});
  }
  return mergeAdjacentSegments(segments);
}

export function resolveOutreachGateLayout({
  globalBotOpen,
  isCompactConcurrentViewport,
  isNarrowViewport,
  showDiff,
}: {
  globalBotOpen: boolean;
  isCompactConcurrentViewport: boolean;
  isNarrowViewport: boolean;
  showDiff: boolean;
}): {
  gatePlacement: 'right_column' | 'top_strip';
  diffLayout: 'none' | 'split' | 'inline';
  yieldedByBot: boolean;
} {
  const yieldedByBot = globalBotOpen && isCompactConcurrentViewport;
  const gatePlacement = yieldedByBot || isNarrowViewport ? 'top_strip' : 'right_column';
  const diffLayout = !showDiff
    ? 'none'
    : yieldedByBot || isNarrowViewport
      ? 'inline'
      : 'split';
  return {gatePlacement, diffLayout, yieldedByBot};
}

export function createOutreachOpId(prefix: 'manual-send' | 'contact-event'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface OutreachSidebarItem {
  lead: LeadSummary;
  draft: ProspectOutreachDraft | null;
}

export function buildOutreachSidebarItems(
  leads: readonly LeadSummary[],
  drafts: readonly ProspectOutreachDraft[],
): OutreachSidebarItem[] {
  const byLeadId = new Map<string, ProspectOutreachDraft>();
  for (const draft of drafts) {
    byLeadId.set(draft.leadId, draft);
  }
  const seen = new Set<string>();
  const items: OutreachSidebarItem[] = [];
  for (const draft of drafts) {
    seen.add(draft.leadId);
    items.push({lead: draft.lead, draft});
  }
  for (const lead of leads) {
    if (seen.has(lead.id)) continue;
    items.push({lead, draft: byLeadId.get(lead.id) ?? null});
  }
  return items;
}
