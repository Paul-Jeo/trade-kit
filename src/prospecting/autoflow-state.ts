import {
  DOSSIER_DIMENSIONS,
  type LeadSummary,
  type ProspectAnalyticsSummary,
  type ProspectBatchSummary,
  type ProspectContactLog,
  type ProspectMailbox,
  type ProspectOutreachDraft,
} from '../prospect-types.ts';
import {
  isMailboxCompanyAligned,
  isOutreachDraftReadOnly,
  isOutreachDraftTerminal,
} from './outreach-send-state.ts';
import type {BiBatchRow, NineGateEvaluation} from './prospect-bi-view.ts';

export type AutoFlowStepIndex = 0 | 1 | 2 | 3 | 4;

/**
 * Strictly select deduplicated active leads belonging to batchId.
 * Never falls back to other batches' leads when a specific batch has 0 matching leads.
 */
export function selectAutoFlowBatchLeads(
  leads: readonly LeadSummary[],
  batchId: string | null,
): LeadSummary[] {
  const seen = new Set<string>();
  const out: LeadSummary[] = [];
  for (const lead of leads) {
    if (lead.status !== 'active') continue;
    if (batchId !== null && lead.sourceBatchId !== batchId) continue;
    if (seen.has(lead.id)) continue;
    seen.add(lead.id);
    out.push(lead);
  }
  return out;
}

export function buildSendConfirmKey({
  batchId,
  draftId,
  version,
  companyId,
  senderEmail,
}: {
  batchId: string | null;
  draftId: string;
  version: number;
  companyId: string;
  senderEmail: string;
}): string {
  return [
    batchId ?? '',
    draftId,
    `v${version}`,
    companyId,
    senderEmail.trim().toLowerCase(),
  ].join('::');
}

export interface AutoFlowSendControlState {
  isSent: boolean;
  isPendingReceiptLock: boolean;
  isReadOnly: boolean;
  manualSafetyBlocked: boolean;
  mailboxSafetyBlocked: boolean;
  confirmKey: string | null;
  isConfirmed: boolean;
  canFinalize: boolean;
  canMark: boolean;
  canToggleConfirm: boolean;
  canMailboxSend: boolean;
}

export function evaluateAutoFlowSendControls({
  batchId,
  draft,
  eval9,
  mailbox,
  companyId,
  confirmedKeys,
  workspaceLoading,
  workspaceError,
  mailboxError,
  biRefreshing,
  leadsError,
  outreachError,
  busy,
}: {
  batchId: string | null;
  draft: ProspectOutreachDraft | null;
  eval9: NineGateEvaluation;
  mailbox: ProspectMailbox | null;
  companyId: string;
  confirmedKeys: ReadonlyMap<string, string>;
  workspaceLoading: boolean;
  workspaceError: string;
  mailboxError: string;
  biRefreshing: boolean;
  leadsError: string;
  outreachError: string;
  busy: boolean;
}): AutoFlowSendControlState {
  const isSent = isOutreachDraftTerminal(draft?.status);
  const isPendingReceiptLock = Boolean(
    draft && !isSent && (draft.status === 'sending' || Boolean(draft.pendingSendOpId)),
  );
  const isReadOnly = isOutreachDraftReadOnly(draft, Boolean(draft));
  const manualSafetyBlocked = biRefreshing || Boolean(leadsError) || Boolean(outreachError);
  const mailboxAligned = isMailboxCompanyAligned(mailbox, companyId);
  const mailboxReady = Boolean(
    mailbox && mailboxAligned && !workspaceLoading && !workspaceError && !mailboxError,
  );
  const mailboxSafetyBlocked = manualSafetyBlocked || !mailboxReady;

  const confirmKey =
    draft && mailbox
      ? buildSendConfirmKey({
          batchId,
          draftId: draft.id,
          version: draft.version,
          companyId,
          senderEmail: mailbox.senderEmail,
        })
      : null;
  const isConfirmed = Boolean(draft && confirmKey && confirmedKeys.get(draft.id) === confirmKey);

  const canActOnDraft = Boolean(draft && !isSent && !isPendingReceiptLock && !busy && eval9.allPassed);
  const canFinalize = Boolean(
    canActOnDraft && !manualSafetyBlocked && draft!.status !== 'ready_for_manual_send',
  );
  const canMark = Boolean(
    canActOnDraft && !manualSafetyBlocked && draft!.status === 'ready_for_manual_send',
  );
  const canToggleConfirm = Boolean(canActOnDraft && !mailboxSafetyBlocked);
  const canMailboxSend = Boolean(canToggleConfirm && isConfirmed);

  return {
    isSent,
    isPendingReceiptLock,
    isReadOnly,
    manualSafetyBlocked,
    mailboxSafetyBlocked,
    confirmKey,
    isConfirmed,
    canFinalize,
    canMark,
    canToggleConfirm,
    canMailboxSend,
  };
}

export interface AutoFlowStepProgress {
  stepCounts: readonly [number, number, number, number, number];
  completedSteps: readonly [boolean, boolean, boolean, boolean, boolean];
  initialStep: AutoFlowStepIndex;
}

function isLeadVerified(lead: LeadSummary): boolean {
  return (
    Boolean(lead.outreachEligibility.eligible) &&
    DOSSIER_DIMENSIONS.every(d => lead.dimensions[d] === 'verified')
  );
}

function isPendingDraftStatus(status: ProspectOutreachDraft['status']): boolean {
  return (
    status === 'internal_draft' ||
    status === 'ready_for_manual_send' ||
    status === 'ready_to_send' ||
    status === 'send_failed'
  );
}

export function deriveAutoFlowStepProgress({
  batchRow,
  batchLeads,
  draftByLeadId,
  logs,
  analytics,
}: {
  batchRow: BiBatchRow | null;
  batchLeads: readonly LeadSummary[];
  draftByLeadId: ReadonlyMap<string, ProspectOutreachDraft>;
  logs: readonly Pick<ProspectContactLog, 'leadId' | 'eventKind'>[];
  analytics: ProspectAnalyticsSummary | null;
}): AutoFlowStepProgress {
  const repliedSet = new Set<string>();
  const sentLogSet = new Set<string>();
  for (const log of logs) {
    if (log.eventKind === 'auto_sent' || log.eventKind === 'manual_first_touch') sentLogSet.add(log.leadId);
    if (log.eventKind === 'replied') repliedSet.add(log.leadId);
  }
  for (const item of analytics?.repliedLeads ?? []) repliedSet.add(item.leadId);

  const candidates = batchRow ? batchRow.candidateCount : batchLeads.length;
  let verified = 0;
  let confirmableDrafts = 0;
  let totalDrafts = 0;
  let contacted = 0;
  let replied = 0;

  for (const lead of batchLeads) {
    const draft = draftByLeadId.get(lead.id);
    const isContacted =
      sentLogSet.has(lead.id) ||
      Boolean(lead.hasContacted) ||
      draft?.status === 'sent' ||
      draft?.status === 'manually_sent' ||
      lead.outreachStatus === 'sent' ||
      lead.outreachStatus === 'manually_sent';
    const liveVerified = isLeadVerified(lead);
    if ((!lead.ignored || isContacted) && (liveVerified || isContacted)) verified += 1;
    if (draft) totalDrafts += 1;
    if (!isContacted && !lead.dnc && !lead.ignored && liveVerified && draft && isPendingDraftStatus(draft.status)) {
      confirmableDrafts += 1;
    }
    if (isContacted) contacted += 1;
    if (lead.hasReplied || repliedSet.has(lead.id)) replied += 1;
  }

  const effVerified = batchRow ? batchRow.verifiedCount : verified;
  const effConfirmableDrafts = batchRow ? batchRow.draftCount : confirmableDrafts;
  const effContacted = batchRow ? batchRow.contactedCount : contacted;
  const effReplied = batchRow ? batchRow.repliedCount : replied;

  const initialStep: AutoFlowStepIndex = batchRow
    ? batchRow.stepIndex
    : effContacted > 0
      ? 4
      : effVerified > 0 && effConfirmableDrafts > 0
        ? 3
        : effVerified > 0
          ? 2
          : candidates > 0
            ? 1
            : 0;

  const completedSteps: readonly [boolean, boolean, boolean, boolean, boolean] = [
    candidates > 0,
    effVerified > 0,
    effContacted > 0 || (effVerified > 0 && effConfirmableDrafts > 0),
    effContacted > 0,
    effReplied > 0,
  ];

  return {
    stepCounts: [candidates, effVerified, totalDrafts, effContacted, effReplied],
    completedSteps,
    initialStep,
  };
}

export function resolveBatchIdWithFallback(
  requestedId: string | null,
  batches: readonly Pick<ProspectBatchSummary, 'id'>[],
  allowAll: boolean,
): {effectiveId: string | null; staleRequestedId: boolean} {
  if (!requestedId) {
    return {
      effectiveId: allowAll ? null : (batches[0]?.id ?? null),
      staleRequestedId: false,
    };
  }
  if (batches.some(b => b.id === requestedId)) {
    return {effectiveId: requestedId, staleRequestedId: false};
  }
  return {
    effectiveId: allowAll ? null : (batches[0]?.id ?? null),
    staleRequestedId: true,
  };
}

export function buildStructuredSearchQuery({
  product,
  customerType,
  market,
}: {
  product: string;
  customerType: string;
  market: string;
}): string {
  const cleanProduct = product.trim();
  if (!cleanProduct) return '';
  const cleanType = customerType.trim();
  const cleanMarket = market.trim();
  const parts: string[] = [cleanProduct];
  if (cleanType && !cleanProduct.toLowerCase().includes(cleanType.toLowerCase())) {
    parts.push(cleanType);
  }
  if (cleanMarket && !cleanProduct.toLowerCase().includes(cleanMarket.toLowerCase())) {
    parts.push(cleanMarket);
  }
  return parts.join(' ').trim().slice(0, 200);
}
