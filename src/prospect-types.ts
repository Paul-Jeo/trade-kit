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

export interface ProspectEvidence extends SourceExcerpt {
  id: string;
  leadId: string;
  sourceType: ProspectSource;
  status: 'active' | 'revoked';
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
