import {
  canReleaseUnconfirmedSend,
  sendReleaseWaitMinutes,
} from '../prospect-rules.ts';
import type {
  BatchSendOutreachInput,
  BatchSendOutreachResult,
  OutreachGate,
  ProspectMailbox,
  ProspectOutreachDraft,
} from '../prospect-types.ts';
import {
  summarizeOutreachGates,
  type OutreachEditorForm,
} from './outreach-state.ts';

export function mailChannelLabel(channel: string | null | undefined): string {
  if (channel === 'gmail') return 'Gmail';
  if (channel === 'gmail_mcp') return 'Gmail MCP';
  return channel?.trim() || '绑定邮箱';
}

export function isOutreachDraftTerminal(
  status: ProspectOutreachDraft['status'] | null | undefined,
): boolean {
  return status === 'sent' || status === 'manually_sent';
}

export function isOutreachDraftReadOnly(
  draft: ProspectOutreachDraft | null,
  isLeadReady: boolean,
): boolean {
  if (!isLeadReady || !draft) return true;
  return (
    draft.status === 'manually_sent' ||
    draft.status === 'sent' ||
    draft.status === 'sending' ||
    Boolean(draft.pendingSendOpId) ||
    Boolean(draft.lead.dnc)
  );
}

export function isMailboxCompanyAligned(
  mailbox: ProspectMailbox | null,
  currentCompanyId: string,
): boolean {
  return Boolean(mailbox && mailbox.companyId && mailbox.companyId === currentCompanyId);
}

export function canRecoverPendingSend({
  draft,
  mailbox,
  currentCompanyId,
  busy,
  ready,
  selectedLeadId,
}: {
  draft: ProspectOutreachDraft | null;
  mailbox: ProspectMailbox | null;
  currentCompanyId: string;
  busy: boolean;
  ready: boolean;
  selectedLeadId?: string | null;
}): boolean {
  if (!ready || !draft || !mailbox || busy) return false;
  if (selectedLeadId !== undefined && draft.leadId !== selectedLeadId) return false;
  if (!isMailboxCompanyAligned(mailbox, currentCompanyId)) return false;
  return Boolean(draft.pendingSendOpId) && draft.status !== 'sent' && draft.status !== 'manually_sent';
}

export interface PendingSendAccess {
  draft: ProspectOutreachDraft | null;
  mailbox: ProspectMailbox | null;
  currentCompanyId: string;
  busy: boolean;
  ready: boolean;
  selectedLeadId?: string | null;
}

/** The mailbox found nothing, and the send is old enough for "nothing found" to be trusted. */
export function canReleasePendingSend(access: PendingSendAccess): boolean {
  const {draft} = access;
  return canRecoverPendingSend(access) && draft !== null && canReleaseUnconfirmedSend(draft.sendClaimedAt);
}

/** Why unlocking is not possible yet, in plain words; empty once it is. */
export function describePendingSendReleaseWait(draft: ProspectOutreachDraft): string {
  if (canReleaseUnconfirmedSend(draft.sendClaimedAt)) return '';
  return `还要等 ${sendReleaseWaitMinutes(draft.sendClaimedAt)} 分钟才能解锁：邮箱可能还没记录这封邮件。`;
}

export function canOneClickSendDraft({
  draft,
  mailbox,
  currentCompanyId,
  form,
  gates,
  busy,
  refreshing,
  hasConflict,
  ready,
  selectedLeadId,
}: {
  draft: ProspectOutreachDraft | null;
  mailbox: ProspectMailbox | null;
  currentCompanyId: string;
  form: OutreachEditorForm;
  gates: readonly OutreachGate[];
  busy: boolean;
  refreshing: boolean;
  hasConflict: boolean;
  ready: boolean;
  selectedLeadId?: string | null;
}): boolean {
  if (!ready || !draft || !mailbox || busy || refreshing || hasConflict) return false;
  if (selectedLeadId !== undefined && draft.leadId !== selectedLeadId) return false;
  if (!isMailboxCompanyAligned(mailbox, currentCompanyId)) return false;
  if (draft.pendingSendOpId || draft.lead.dnc) return false;
  if (
    draft.status === 'sent' ||
    draft.status === 'manually_sent' ||
    draft.status === 'sending' ||
    draft.status === 'invalidated'
  ) {
    return false;
  }
  if (!form.recipientName.trim() || !form.recipientEmail.trim()) return false;
  return summarizeOutreachGates(gates).allPassed;
}

export function isDraftBatchSendable(
  draft: ProspectOutreachDraft | null,
  mailbox: ProspectMailbox | null,
  currentCompanyId: string,
): boolean {
  if (!draft || !mailbox) return false;
  if (!isMailboxCompanyAligned(mailbox, currentCompanyId)) return false;
  if (draft.pendingSendOpId || draft.lead.dnc) return false;
  if (
    draft.status === 'sent' ||
    draft.status === 'manually_sent' ||
    draft.status === 'sending' ||
    draft.status === 'invalidated'
  ) {
    return false;
  }
  if (draft.senderCompanyId !== currentCompanyId) return false;
  return summarizeOutreachGates(draft.gates).allPassed;
}

export function buildBatchSendPayload({
  selectedDraftIds,
  drafts,
  mailbox,
  currentCompanyId,
  opId,
}: {
  selectedDraftIds: readonly string[];
  drafts: readonly ProspectOutreachDraft[];
  mailbox: ProspectMailbox;
  currentCompanyId: string;
  opId: string;
}): BatchSendOutreachInput | null {
  const byId = new Map<string, ProspectOutreachDraft>();
  for (const draft of drafts) byId.set(draft.id, draft);
  const draftIds: string[] = [];
  const versions: Record<string, number> = {};
  const seen = new Set<string>();
  for (const id of selectedDraftIds) {
    if (seen.has(id)) continue;
    const draft = byId.get(id);
    if (!draft || !isDraftBatchSendable(draft, mailbox, currentCompanyId)) continue;
    seen.add(id);
    draftIds.push(draft.id);
    versions[draft.id] = draft.version;
  }
  if (draftIds.length === 0) return null;
  return {
    opId,
    draftIds,
    versions,
    finalizeAndSend: true,
    currentCompanyId,
    senderEmail: mailbox.senderEmail,
    mailChannel: mailbox.mailChannel,
  };
}

export interface BatchSendSummary {
  total: number;
  succeeded: number;
  failed: number;
  failedItems: {draftId: string; companyName: string; error: string}[];
}

export function summarizeBatchSendResult(
  result: BatchSendOutreachResult,
  drafts: readonly ProspectOutreachDraft[],
): BatchSendSummary {
  const nameByDraftId = new Map<string, string>();
  for (const draft of drafts) nameByDraftId.set(draft.id, draft.lead.companyName);
  let succeeded = 0;
  const failedItems: {draftId: string; companyName: string; error: string}[] = [];
  for (const item of result.items) {
    if (item.ok) {
      succeeded += 1;
    } else {
      failedItems.push({
        draftId: item.draftId,
        companyName: nameByDraftId.get(item.draftId) ?? '潜客草稿',
        error: item.error || '发送未完成，请核对草稿门禁与发件箱状态',
      });
    }
  }
  return {
    total: result.items.length,
    succeeded,
    failed: failedItems.length,
    failedItems,
  };
}
