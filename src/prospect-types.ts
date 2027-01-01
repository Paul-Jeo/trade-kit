export interface RegionMarketMetric {
  region: string;
  demandLevel?: string;
  estimatedVolume?: string;
  priceRange?: string;
  note: string;
}

export interface ResearchInput {
  productName: string;
  region?: string;
  customerProfile?: string;
  keywords?: string[];
  regionMetrics?: RegionMarketMetric[];
}

export interface HsCandidate { code: string; label: string }
export interface SourceExcerpt { url: string; excerpt: string; lineRef: string }

export interface MarketResearchReport extends ResearchInput {
  id: string;
  hsCandidates: HsCandidate[];
  selectedHsCode: string | null;
  hsVersion: number;
  hsHistory: { code: string; version: number; changedAt: string }[];
  stale: boolean;
  staleReason: string | null;
  status: 'needs_review' | 'ready';
  summary: string;
  sources: SourceExcerpt[];
  createdAt: string;
  updatedAt: string;
}

export const PROSPECT_BUCKETS = [
  'new_company', 'known_new_evidence', 'unchanged', 'duplicate', 'excluded', 'pending_review', 'error',
] as const;
export type ProspectBucket = typeof PROSPECT_BUCKETS[number];
export type ProspectCounts = Record<ProspectBucket, number>;
export const PROSPECT_SOURCES = ['public_web','controlled_maps','optional_api','agent_web','google_maps',
  'customs_public','manual_import'] as const;
export type ProspectSource = typeof PROSPECT_SOURCES[number];
export const DISCOVERY_SOURCES = ['agent_web','customs_public','google_maps'] as const satisfies readonly ProspectSource[];
export const PROSPECT_WORKFLOW_KEYS = ['prospect_research','prospect_find','prospect_draft','prospect_send',
  'prospect_sync_replies','prospecting_autopilot'] as const;
export type ProspectWorkflowKey = typeof PROSPECT_WORKFLOW_KEYS[number];

export interface ProspectQuery {
  query: string;
  sourceMode: ProspectSource;
  urls?: string[];
}

export type LeadEnrichmentStatus = 'pending' | 'enriched' | 'partial' | 'failed';
export type ProspectLeadStage = 'pending_review' | 'contacted' | 'replied' | 'converted' | 'ignored';

export interface ProspectSocialLinks {
  linkedin?: string;
  facebook?: string;
  instagram?: string;
  twitter?: string;
}

export const PROSPECT_ADDRESS_KINDS = ['operating','registered','other'] as const;
export const PROSPECT_MAPS_VERDICTS = ['unverified','verified','mismatch','uncertain'] as const;
export type ProspectAddressKind = typeof PROSPECT_ADDRESS_KINDS[number];
export type ProspectMapsVerdict = typeof PROSPECT_MAPS_VERDICTS[number];

export interface ProspectAddress {
  id: string;
  kind: ProspectAddressKind;
  address: string;
  country?: string;
  mapsUrl?: string;
  mapsVerdict: ProspectMapsVerdict;
  mapsNote?: string;
  mapsReviewedAt?: string | null;
  sourceUrl?: string;
}

export interface ProspectContact {
  id: string;
  name: string;
  title?: string;
  email?: string;
  phone?: string;
  whatsapp?: string;
  isPrimary?: boolean;
  note?: string;
}

interface LeadDetails {
  contactTitle?: string;
  addresses?: ProspectAddress[];
  contacts?: ProspectContact[];
  verificationHold?: boolean;
}

export interface ProspectIdentity extends LeadDetails {
  companyName: string;
  domain?: string;
  email?: string;
  country?: string;
  phone?: string;
  whatsapp?: string;
  contactPerson?: string;
  socialLinks?: ProspectSocialLinks;
  sourceUrl?: string;
}

export interface ProspectLead extends ProspectIdentity {
  id: string;
  sourceBatchId: string;
  crmCustomerId: string | null;
  status: 'active' | 'withdrawn';
  enrichmentStatus?: LeadEnrichmentStatus;
  summary?: string;
  ignored?: boolean;
  notes?: string;
}

export const DOSSIER_DIMENSIONS = ['company_identity','product_fit','direct_import_signal','contact_channel'] as const;
export type DossierDimension = typeof DOSSIER_DIMENSIONS[number];
export type DossierStatus = 'verified' | 'pending' | 'conflict' | 'not_found';
export const EVIDENCE_SOURCES = ['public_web','maps','macro_trade_stats','company_registry','trade_record','optional_api'] as const;
export interface EvidenceInput extends SourceExcerpt {
  dimensionKey: DossierDimension;
  sourceKind: typeof EVIDENCE_SOURCES[number];
  verdict: 'supports' | 'contradicts' | 'pending';
}
export interface ProspectEvidence extends EvidenceInput {
  id: string;
  leadId: string;
  sourceType: ProspectSource;
  status: 'active' | 'revoked';
  createdAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
  restoredAt: string | null;
  history: {action: 'revoke' | 'restore'; at: string; memberId: string; reason?: string}[];
}
export interface DossierAssessment {
  dimensions: Record<DossierDimension,DossierStatus>;
  outreachEligibility: {eligible: boolean; reason: string | null};
}
export interface ProspectCrmCustomer { id: string; name: string; email: string }
export interface LeadSummary extends ProspectLead, DossierAssessment {
  /** Present on the screening list. Existing clients and dossier snapshots can omit these projections. */
  sourceTypes?: ProspectSource[];
  outreachStatus?: ProspectOutreachDraft['status'] | null;
  hasReplied?: boolean;
  hasContacted?: boolean;
  linkedCrmCustomerId: string | null;
  linkedCrm: ProspectCrmCustomer | null;
  convertedAt: string | null;
  dossierUpdatedAt: string | null;
  dnc: boolean;
}
export interface ProspectLeadFilters {
  country?: string;
  source?: ProspectSource;
  hasEmail?: boolean;
  hasPhone?: boolean;
  productFit?: DossierStatus;
  outreachStatus?: ProspectOutreachDraft['status'] | 'none';
  stage?: 'all' | ProspectLeadStage;
  query?: string;
}

export interface LeadUpdateInput extends LeadDetails {
  ignored?: boolean;
  notes?: string;
  email?: string;
  phone?: string;
  whatsapp?: string;
  contactPerson?: string;
  country?: string;
}

export interface LeadDossier extends LeadSummary {
  evidences: ProspectEvidence[];
}
export interface DossierRunInput { urls?: string[] }

export const PROSPECT_CRM_FIELDS = ['name','email','note'] as const;
export type ProspectCrmField = typeof PROSPECT_CRM_FIELDS[number];
export type ConversionMode = 'create_new' | 'link_existing';
export type CrmDecisions = Partial<Record<ProspectCrmField,'keep_crm' | 'use_prospect'>>;
export type AppliedFields = Partial<Record<ProspectCrmField,string>>;
export interface CrmFieldDiff {
  field: ProspectCrmField;
  action: ConversionMode | 'fill_empty' | 'conflict_choice' | 'unchanged';
  reason?: string;
  protectedByManual: boolean;
  crmValue: string;
  prospectValue: string;
}
export interface ProspectCrmDiff {
  mode: ConversionMode;
  fields: CrmFieldDiff[];
  targetCustomerId: string | null;
  candidates: ProspectCrmCustomer[];
  requiresTargetSelection: boolean;
  dnc: boolean;
  crmVersionToken: string;
}
export interface CrmDiffInput { targetCustomerId?: string | null }
export interface ConvertCrmInput extends CrmDiffInput {
  opId: string;
  crmVersionToken: string;
  decisions: CrmDecisions;
}
export interface ProspectConversion {
  opId: string;
  leadId: string;
  crmCustomerId: string;
  mode: ConversionMode;
  appliedFields: AppliedFields;
  convertedAt: string;
  workspaceRevision: number;
  dnc: boolean;
}

export interface MapsReviewInput {
  url: string;
  result: 'verified' | 'mismatch' | 'uncertain';
  note: string;
}
export interface MapsReview extends MapsReviewInput { reviewedAt: string; memberId: string }
export interface MapsEntry extends ProspectIdentity, MapsReviewInput {}

export interface ProspectCandidate extends ProspectIdentity, SourceExcerpt {
  summary?: string;
  enrichmentStatus?: LeadEnrichmentStatus;
  exclusionReason?: string;
  hardExcluded?: boolean;
  reviewReason?: string;
  error?: string;
}

export type RestoreAction = 'restore' | 'undo';
export interface ProspectHit extends ProspectCandidate {
  id: string;
  bucket: ProspectBucket;
  leadId: string | null;
  crmCustomerId: string | null;
  duplicateOf: string | null;
  restoredFromExcluded: boolean;
  audit: { action: RestoreAction; memberId: string; at: string }[];
  mapsReviews: MapsReview[];
  mapsUrl: string | null;
}

export interface ProspectBatchSummary {
  id: string;
  query: string;
  sourceMode: ProspectSource;
  effectiveSource: ProspectSource;
  fallbackReason: string | null;
  searchProvider?: string | null;
  searchDegraded?: boolean;
  rawHitCount: number;
  counts: ProspectCounts;
  mapsUrl: string | null;
  createdAt: string;
}
export interface ProspectBatch extends ProspectBatchSummary { hits: ProspectHit[] }
export interface ProspectPermissions { canResearch: boolean; canProspect: boolean }
export interface ProspectWorkspace {
  permissions: ProspectPermissions;
  reports: MarketResearchReport[];
  batches: ProspectBatchSummary[];
  mailbox?: ProspectMailbox | null;
  mailboxError?: string | null;
}

export type OutreachGateCode = 'dnc' | 'historical_bounce' | 'unsubscribed_or_refused' | 'sender_company_mismatch'
  | 'dossier_not_eligible' | 'evidence_revoked' | 'over_commitment' | 'unresolved_placeholder' | 'missing_recipient_or_email';
export interface OutreachGate {
  code: OutreachGateCode;
  status: 'passed' | 'blocked';
  reason: string;
}
export interface OutreachFields {
  senderCompanyId: string;
  recipientName: string;
  recipientEmail: string;
  editedSubject: string;
  editedBody: string;
}
export interface OutreachReviewInput { version?: number; currentCompanyId?: string }
export type SaveOutreachDraftInput = Partial<OutreachFields> & OutreachReviewInput & {createOnly?: boolean};
export interface ProspectOutreachDraft extends OutreachFields {
  id: string;
  leadId: string;
  modelSubject: string;
  modelBody: string;
  status: 'internal_draft' | 'ready_for_manual_send' | 'ready_to_send' | 'sending' | 'sent' | 'send_failed'
    | 'manually_sent' | 'invalidated';
  senderEmail: string;
  mailChannel: string;
  providerMessageId: string | null;
  providerThreadId: string | null;
  sentAt: string | null;
  sendError: string | null;
  pendingSendOpId?: string | null;
  /** When the send that is still awaiting a receipt was started. */
  sendClaimedAt?: string | null;
  invalidatedReason: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  lead: LeadSummary;
  gates: OutreachGate[];
}

export interface BatchGenerateOutreachInput {
  leadIds: string[];
  senderCompanyId?: string;
  currentCompanyId?: string;
}
export type ProspectDraftGeneration = 'existing' | 'model' | 'template';
export interface BatchGenerateOutreachItem {
  leadId: string;
  ok: boolean;
  draft?: ProspectOutreachDraft;
  /** Existing versions must never be treated as new automation output. */
  generation?: ProspectDraftGeneration;
  error?: string;
}
export interface BatchGenerateOutreachResult { items: BatchGenerateOutreachItem[] }
export interface ProspectMailbox {
  senderEmail: string;
  mailChannel: 'gmail' | 'gmail_mcp';
  companyId: string;
}
export interface SendOutreachInput extends OutreachReviewInput {
  finalizeAndSend?: boolean;
  lookupOnly?: boolean;
  /** With the original opId: unlock the draft when the mailbox confirms the mail was never sent. */
  releaseIfMissing?: boolean;
  draftId: string;
  opId: string;
  mailChannel?: string;
  senderEmail?: string;
}
export type SendOutreachResult =
  | { draft: ProspectOutreachDraft; log: ProspectContactLog }
  /** The locked send was confirmed as never delivered; the draft can be edited and sent again. */
  | { draft: ProspectOutreachDraft; released: true };
export interface BatchSendOutreachInput extends Omit<SendOutreachInput,'draftId' | 'version'> {
  draftIds: string[];
  versions?: Record<string,number>;
}
export type BatchSendOutreachItem = Partial<SendOutreachResult> & {
  draftId: string;
  ok: boolean;
  error?: string;
  gates?: OutreachGate[];
};
export interface BatchSendOutreachResult { items: BatchSendOutreachItem[] }

export const CONTACT_EVENTS = ['replied','bounced','out_of_office','unsubscribed','refused'] as const;
export type ContactEvent = typeof CONTACT_EVENTS[number];
export interface ContactInput { opId: string; occurredAt?: string; note?: string }
export interface ContactEventInput extends ContactInput { eventKind: ContactEvent }
export type MarkSentInput = ContactInput & OutreachReviewInput;
export interface ProspectContactLog extends ContactInput {
  id: string;
  leadId: string;
  draftId: string | null;
  eventKind: ContactEvent | 'manual_first_touch' | 'auto_sent';
  providerMessageId?: string | null;
  providerThreadId?: string | null;
  mailChannel?: string;
  contactEmail: string;
  occurredAt: string;
  createdAt: string;
}
export interface ProspectAnalyticsRepliedLead {
  leadId: string;
  companyName: string;
  contactEmail: string;
  repliedAt: string;
}
export interface ProspectAnalyticsSummary {
  totalLeads: number;
  draftCount: number;
  sentCount: number;
  unbouncedCount: number;
  bouncedLeads: {leadId:string; companyName:string; contactEmail:string; bouncedAt:string}[];
  repliedCount: number;
  bouncedCount: number;
  unsubscribedCount: number;
  /** Fraction of contacted leads who replied, from 0 to 1. */
  replyRate: number;
  repliedLeads: ProspectAnalyticsRepliedLead[];
  recentLogs: ProspectContactLog[];
}
export interface SyncRepliesInput { opId: string; mailChannel?: string; since?: string }
export interface SyncRepliesResult {
  syncedCount: number;
  repliedCount: number;
  bouncedCount: number;
  skippedCount: number;
  logs: ProspectContactLog[];
}
export interface FollowupStep { stepKind: 'day_3' | 'day_7'; dueAt: string }
export type FollowupAction = 'complete' | 'dismiss';
export interface ProspectFollowup extends FollowupStep {
  id: string;
  leadId: string;
  draftId: string;
  contactLogId: string;
  status: 'scheduled' | 'completed' | 'cancelled' | 'blocked_dnc';
  cancelReason: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface FollowupQueue {
  followups: (ProspectFollowup & {lead: LeadSummary; stopped: boolean})[];
  logs: ProspectContactLog[];
}

export interface ProspectAutopilotRequest {
  opId: string;
  botId: string;
  chatId?: string;
  productName: string;
  region?: string;
  customerProfile?: string;
  keywords?: string[];
  sourceMode?: ProspectSource;
  query?: string;
  urls?: string[];
  currentCompanyId: string;
  maxLeads?: number;
  autoSend?: boolean;
}

export type ProspectAutopilotStageStatus = 'succeeded' | 'partial' | 'blocked' | 'skipped' | 'failed';

export interface ProspectAutopilotResult {
  workflowKey: 'prospecting_autopilot';
  opId: string;
  status: 'completed' | 'partial' | 'blocked';
  summary: string;
  analyticsUrl: '/prospecting/followups';
  outreachUrl: '/prospecting/outreach';
  stages: {
    research: {
      status: ProspectAutopilotStageStatus;
      reportId: string | null;
      selectedHsCode: string | null;
      hsCandidateCount: number;
      error?: string;
    };
    find: {
      status: ProspectAutopilotStageStatus;
      batchId: string | null;
      effectiveSource: ProspectSource;
      rawHitCount: number;
      newCompanyCount: number;
      fallbackReason: string | null;
      error?: string;
    };
    screen: {
      status: ProspectAutopilotStageStatus;
      candidateCount: number;
      selectedLeadIds: string[];
      skippedDncCount: number;
      skippedNoEmailCount: number;
    };
    draft: {
      status: ProspectAutopilotStageStatus;
      attemptedCount: number;
      createdCount: number;
      reusedExistingCount: number;
      failedCount: number;
      draftIds: string[];
      failedItems: {leadId: string; error: string}[];
    };
    send: {
      status: ProspectAutopilotStageStatus;
      attemptedCount: number;
      sentCount: number;
      failedCount: number;
      blockedReason?: string;
      failedItems: {draftId: string; error: string}[];
    };
  };
}

export interface BotWorkflowDescriptor {
  key: ProspectWorkflowKey;
  title: string;
  description: string;
  steps: ProspectWorkflowKey[];
  requiresNeedsYouApproval: boolean;
  resultUrl: string;
}
