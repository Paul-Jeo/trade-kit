export interface ResearchInput {
  productName: string;
  region?: string;
  customerProfile?: string;
  keywords?: string[];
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
export type ProspectSource = 'public_web' | 'controlled_maps' | 'optional_api';

export interface ProspectQuery {
  query: string;
  sourceMode: ProspectSource;
  urls?: string[];
}

export interface ProspectIdentity {
  companyName: string;
  domain?: string;
  email?: string;
  country?: string;
}

export interface ProspectLead extends ProspectIdentity {
  id: string;
  sourceBatchId: string;
  crmCustomerId: string | null;
  status: 'active' | 'withdrawn';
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
  linkedCrmCustomerId: string | null;
  linkedCrm: ProspectCrmCustomer | null;
  convertedAt: string | null;
  dossierUpdatedAt: string | null;
  dnc: boolean;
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
}
