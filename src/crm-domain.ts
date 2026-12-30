import type {ChatPlatform, WaAccountStatus} from './chat-types.ts';
import type {Quote} from './domain.ts';

export const CRM_OPPORTUNITY_STAGES = ['S1', 'S2', 'S3', 'S4', 'S5'] as const;
export const CRM_OPPORTUNITY_STATUSES = ['open', 'paused', 'won', 'lost'] as const;
export const CRM_ACTIVE_TIERS = ['A', 'B', 'C'] as const;
export type CrmOpportunityStage = (typeof CRM_OPPORTUNITY_STAGES)[number];
export type CrmOpportunityStatus = (typeof CRM_OPPORTUNITY_STATUSES)[number];
export type CrmActiveTier = (typeof CRM_ACTIVE_TIERS)[number];
export const CRM_STAGE_LABELS: Record<CrmOpportunityStage, string> = {
  S1: '线索', S2: '需求已核实', S3: '方案已发', S4: '商务谈判', S5: '待确认订单',
};
export const CRM_FOLLOWUP_WORKDAYS: Record<CrmActiveTier, number> = {A: 2, B: 3, C: 5};

type FollowupPlan = {nextFollowup?: string; nextAction?: string};
export type CrmProfile = FollowupPlan & {
  customerId: string;
  tier?: CrmActiveTier;
  archivedAt?: string;
  doNotContact: boolean;
  owner?: string;
  cityPort?: string;
  cycle?: string;
  cycleDays?: number | null;
  needs?: string;
  latestSummary?: string;
  legacySilentActivate: boolean;
  stageNeedsConfirm: boolean;
  version: number;
};

export type CrmOpportunity = FollowupPlan & {
  id: string;
  customerId: string;
  title: string;
  isPrimary: boolean;
  stage: CrmOpportunityStage;
  stageEnteredAt?: string | null;
  status: CrmOpportunityStatus;
  pausedResumeDate?: string;
  wonAt?: string;
  wonBasis?: 'order' | 'manual' | 'legacy';
  historicalWon: boolean;
  lostAt?: string;
  lostFromStage?: CrmOpportunityStage;
  lossReasonTagIds: string[];
  linkedOrderIds: string[];
  version: number;
};

type ThreadRef = {platform: ChatPlatform; accountId: string; threadId: string};
export type CrmEvidenceRef =
  | ({kind: 'message'; messageId: string} & ThreadRef)
  | {kind: 'order' | 'event' | 'legacy_log'; id: string};

export type CrmEvent = {
  id: string;
  customerId?: string;
  opportunityId?: string;
  kind: 'followup' | 'chat_summary' | 'stage_change' | 'tier_change' | 'archive_change' | 'order_link';
  actor: string;
  occurredAt: string | null;
  recordedAt: string | null;
  opId: string;
  evidenceRefs: CrmEvidenceRef[];
  visibility: 'account_scoped' | 'workspace_shared';
  summary: string;
  detail?: string;
  channel?: string;
};

export const CRM_TAG_DIMENSIONS = [
  'first_source', 'channel', 'volume', 'role', 'interest', 'concern', 'loss_reason', 'custom',
] as const;
export type CrmTagDimension = (typeof CRM_TAG_DIMENSIONS)[number];
export const CRM_TAG_CARDINALITY: Record<CrmTagDimension, 'single' | 'multi'> = {
  first_source: 'single', channel: 'multi', volume: 'single', role: 'multi',
  interest: 'multi', concern: 'multi', loss_reason: 'multi', custom: 'multi',
};
export type CrmTagTone = 'sky' | 'indigo' | 'amber' | 'orange' | 'rose' | 'emerald' | 'violet' | 'teal' | 'slate';
export type CrmTagDefinition = {
  id: string;
  dimension: CrmTagDimension;
  label: string;
  aliases: readonly string[];
  tone: CrmTagTone;
  system: boolean;
  disabled: boolean;
};

function tag(dimension: CrmTagDimension, key: string, label: string, tone: CrmTagTone,
  ...aliases: string[]): CrmTagDefinition {
  return {id: dimension + ':' + key, dimension, label, aliases, tone, system: true, disabled: false};
}

export const DEFAULT_CRM_TAG_CATALOG: readonly CrmTagDefinition[] = [
  tag('first_source', 'exhibition', '展会', 'sky'),
  tag('first_source', 'referral', '转介绍', 'teal'),
  tag('first_source', 'website', '官网询盘', 'indigo'),
  tag('channel', 'whatsapp', 'WhatsApp', 'emerald', 'WA'),
  tag('channel', 'zalo', 'Zalo', 'sky'),
  tag('channel', 'meta', 'Meta', 'indigo', 'Meta Messenger', 'Messenger'),
  tag('channel', 'email', '邮件', 'violet', 'Email', 'Gmail / 邮件'),
  tag('channel', 'phone', '电话', 'teal'),
  tag('channel', 'wechat', '微信', 'emerald', 'WeChat'),
  tag('volume', 'unclassified', '未分级', 'slate', '未填'),
  tag('volume', 'small', '小单', 'amber'),
  tag('volume', 'medium', '中单', 'sky'),
  tag('volume', 'large', '大单', 'emerald'),
  tag('role', 'importer', '进口商', 'sky'),
  tag('role', 'distributor', '经销商', 'indigo'),
  tag('role', 'retailer', '零售商', 'violet'),
  tag('interest', 'sample', '样品', 'teal', '样品申请'),
  tag('interest', 'customization', '定制', 'orange'),
  tag('concern', 'price', '价格', 'amber'),
  tag('concern', 'delivery', '交期', 'orange'),
  tag('loss_reason', 'price', '价格不合适', 'rose'),
  tag('loss_reason', 'cancelled', '项目取消', 'slate'),
];

export type CrmTagSource = 'system' | 'manual' | 'import' | 'ai';
export type CrmTagAcceptance = 'confirmed' | 'suggested' | 'rejected';
type TagTarget = {entityType: 'customer' | 'opportunity'; entityId: string; tagId: string};
export type CrmTagLink = TagTarget & {
  source: CrmTagSource;
  acceptance: CrmTagAcceptance;
  evidenceVersion: string;
};
export type CrmAiSuggestion = TagTarget & {
  id: string;
  dedupeKey: string;
  evidenceVersion: string;
  status: 'pending' | 'accepted' | 'rejected' | 'invalidated';
  evidenceRefs: CrmEvidenceRef[];
};

export function filterConfirmedTagLinks(links: readonly CrmTagLink[],
  catalog: readonly CrmTagDefinition[] = DEFAULT_CRM_TAG_CATALOG): CrmTagLink[] {
  const enabled = new Set(catalog.filter(t => !t.disabled).map(t => t.id));
  return links.filter(link => link.acceptance === 'confirmed' && enabled.has(link.tagId));
}

export function shouldPresentAiSuggestion(candidate: CrmAiSuggestion, history: readonly CrmAiSuggestion[]): boolean {
  return candidate.status === 'pending' && !history.some(s => s.dedupeKey === candidate.dedupeKey &&
    s.evidenceVersion === candidate.evidenceVersion && s.status !== 'pending');
}

export function isCrmDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value;
}

export function isCrmInstant(value: string): boolean {
  return isCrmDate(value.slice(0, 10)) && /^T(?:[01]\d|2[0-3]):\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/.test(value.slice(10)) &&
    Number.isFinite(Date.parse(value));
}

// Follow-up dates are calendar dates in the workspace, including the cadence anchor.
export function computeDueFollowup(input: {
  today: string;
  lastFollowupDate?: string;
  nextFollowup?: string;
  tier?: CrmActiveTier;
  archivedAt?: string;
  doNotContact?: boolean;
  disabled?: boolean;
  status?: CrmOpportunityStatus;
  pausedResumeDate?: string;
}): boolean {
  const {today, status, pausedResumeDate, nextFollowup, tier, lastFollowupDate} = input;
  if (!isCrmDate(today) || input.archivedAt || input.doNotContact || input.disabled || status === 'won' || status === 'lost') return false;
  if (status === 'paused' && (!pausedResumeDate || !isCrmDate(pausedResumeDate) || today < pausedResumeDate)) return false;
  if (nextFollowup) return isCrmDate(nextFollowup) && today >= nextFollowup;
  if (!tier || !lastFollowupDate || !isCrmDate(lastFollowupDate)) return false;
  const due = new Date(lastFollowupDate);
  for (let remaining = CRM_FOLLOWUP_WORKDAYS[tier]; remaining > 0;) {
    due.setUTCDate(due.getUTCDate() + 1);
    if (due.getUTCDay() !== 0 && due.getUTCDay() !== 6) remaining--;
  }
  return due.getTime() <= Date.parse(today);
}

export function computeSilentDays(lastInboundAt: string | null | undefined, now: string, timeZone: string): number | null {
  if (!lastInboundAt || !isCrmInstant(lastInboundAt) || !isCrmInstant(now)) return null;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {timeZone, year: 'numeric', month: 'numeric', day: 'numeric'});
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
  const midnight = (instant: string) => {
    const parts = formatter.formatToParts(new Date(instant));
    const part = (key: string) => Number(parts.find(p => p.type === key)?.value);
    return Date.UTC(part('year'), part('month') - 1, part('day'));
  };
  return Math.max(0, (midnight(now) - midnight(lastInboundAt)) / 86_400_000);
}

type MessageOrder = {id: string; sentAt: string; createdAt?: string};

function creationTime({createdAt}: MessageOrder): number {
  return createdAt && isCrmInstant(createdAt) ? Date.parse(createdAt) : -Infinity;
}

function isLaterMessage(candidate: MessageOrder, current: MessageOrder): boolean {
  const sent = Date.parse(candidate.sentAt) - Date.parse(current.sentAt);
  if (sent !== 0) return sent > 0;
  const candidateTime = creationTime(candidate), currentTime = creationTime(current);
  return candidateTime === currentTime ? candidate.id > current.id : candidateTime > currentTime;
}

export type CrmThreadSignal = ThreadRef & {
  accountStatus: WaAccountStatus;
  isGroup: boolean;
  resolvedInboundMessageId?: string;
  messages: readonly (MessageOrder & {broadcast?: boolean} & (
    {direction: 'in'; valid: boolean} | {direction: 'out'; status: 'queued' | 'failed' | 'sent' | 'delivered' | 'read'}
  ))[];
};

export function aggregateThreadSignals(threads: readonly CrmThreadSignal[], includeGroups = false) {
  let mustReplyThreadCount = 0;
  let lastInboundAt: string | null = null;
  for (const thread of threads) {
    if (thread.accountStatus !== 'active' || (thread.isGroup && !includeGroups)) continue;
    let inbound: MessageOrder | undefined;
    let repliedAt = -Infinity;
    for (const msg of thread.messages) {
      if (msg.broadcast || !isCrmInstant(msg.sentAt)) continue;
      if (msg.direction === 'in') {
        if (msg.valid && (!inbound || isLaterMessage(msg, inbound))) inbound = msg;
      } else if (msg.status === 'sent' || msg.status === 'delivered' || msg.status === 'read') {
        repliedAt = Math.max(repliedAt, Date.parse(msg.sentAt));
      }
    }
    if (!inbound) continue;
    if (!lastInboundAt || Date.parse(inbound.sentAt) > Date.parse(lastInboundAt)) lastInboundAt = inbound.sentAt;
    if (thread.resolvedInboundMessageId !== inbound.id && repliedAt <= Date.parse(inbound.sentAt)) mustReplyThreadCount++;
  }
  return {mustReply: mustReplyThreadCount > 0, mustReplyThreadCount, lastInboundAt};
}

export function suggestOrderStageHint(linkedOrders: readonly Pick<Quote, 'docType' | 'doc'>[]): CrmOpportunityStage | null {
  let hint: CrmOpportunityStage | null = null;
  for (const order of linkedOrders) {
    if (order.docType !== 'order') continue;
    if (order.doc?.stage === 'deal' || order.doc?.stage === 'shipping') return 'S5';
    if (order.doc?.stage === 'quote') hint = 'S3';
  }
  return hint;
}

export type CrmQueryFilter = {
  view?: 'list' | 'kanban' | 'logs' | 'archived';
  filter?: 'all' | 'must_reply' | 'due_followup' | 'tier_a' | 'silent_activate';
  owner?: string;
  tier?: CrmActiveTier;
  stage?: CrmOpportunityStage;
  status?: CrmOpportunityStatus;
  legacySilentActivate?: boolean;
  stageNeedsConfirm?: boolean;
  tagIds?: string[];
  noMatch?: boolean;
};

// Optional fields can be cleared explicitly over JSON, including archivedAt on restore.
type ProfilePatch = {
  [K in Exclude<keyof CrmProfile, 'customerId' | 'version'>]?: undefined extends CrmProfile[K]
    ? CrmProfile[K] | null : CrmProfile[K];
};
export type CrmActionCommand =
  | {kind: 'update_profile'; customerId: string; patch: ProfilePatch}
  | {kind: 'save_opportunity'; opportunity: CrmOpportunity}
  | {kind: 'save_tag'; tag: CrmTagDefinition}
  | {kind: 'link_tag'; link: CrmTagLink}
  | {kind: 'unlink_tag'; target: TagTarget}
  | {kind: 'decide_suggestion'; id: string; evidenceVersion: string; status: 'accepted' | 'rejected'}
  | {kind: 'record_event'; event: Omit<CrmEvent, 'actor' | 'recordedAt' | 'opId'>}
  | ({kind: 'resolve_reply'; resolvedInboundMessageId: string} & ThreadRef);

type CrmVersions = {profiles?: Record<string, number>; opportunities?: Record<string, number>; catalog?: number};
export type CrmActionRequest = {opId: string; expectedVersions: CrmVersions; commands: CrmActionCommand[]};
export type CrmActionReceipt = {opId: string; versions: CrmVersions; eventIds: string[]; recordedAt: string};
export type CrmSnapshotSummary = {
  active: number;
  archived: number;
  disabled: number;
  opportunities: number;
  mustReply: number;
  mustReplyThreadCount: number;
  dueFollowup: number;
  byStage: Record<CrmOpportunityStage, number>;
  byTagId: Record<string, number>;
};

export const CRM_FILING_SCOPE_MODES = [
  'event_auto',
  'single_thread',
  'selected_threads',
  'authorized_accounts',
] as const;
export type CrmFilingScopeMode = (typeof CRM_FILING_SCOPE_MODES)[number];

export const CRM_FILING_OUTCOME_STATUSES = [
  'linked',
  'created',
  'enriched',
  'unchanged',
  'needs_review',
] as const;
export type CrmFilingOutcomeStatus = (typeof CRM_FILING_OUTCOME_STATUSES)[number];

export const CRM_FILING_STATUS_LABELS: Record<CrmFilingOutcomeStatus, string> = {
  linked: '已关联',
  created: '新建',
  enriched: '补充字段',
  unchanged: '未变更',
  needs_review: '需核对',
};

export type CrmFilingEvidenceRef =
  | ({kind: 'message'; messageId: string} & ThreadRef)
  | ({kind: 'attachment'; mediaId: string; messageId?: string} & ThreadRef);

export type CrmFilingEvidenceExcerpt = {
  quote: string;
  location: string;
  field?: string;
};

export type CrmFilingConflictCandidate = {
  id: string;
  name: string;
  phone: string;
  contact: string;
  matchReason: 'phone' | 'name' | 'phone_and_name';
};

export type CrmAuthorizedAccountScope = {
  accountId: string;
  platform: ChatPlatform;
  label: string;
  displayPhone: string;
  aclEpoch: number;
};

export type CrmFilingCoverageScope = {
  scopeMode: CrmFilingScopeMode;
  accountCount: number;
  threadCount: number;
  threadIds: string[];
};

export type CrmFilingItemResult = {
  threadId: string;
  accountId: string;
  platform: ChatPlatform;
  customerId: string | null;
  customerName: string | null;
  status: CrmFilingOutcomeStatus;
  statusLabel: string;
  updatedFields: string[];
  addedTagIds: string[];
  protectedFields: string[];
  conflictCandidates: CrmFilingConflictCandidate[];
  evidenceRefs: CrmFilingEvidenceRef[];
  evidenceExcerpts: CrmFilingEvidenceExcerpt[];
  deduplicated: boolean;
  reason?: string;
};

export type CrmFilingResponse = {
  scopeMode: CrmFilingScopeMode;
  authorizedAccounts: CrmAuthorizedAccountScope[];
  coverageScope: CrmFilingCoverageScope;
  deduplicated: boolean;
  summary: {
    totalThreads: number;
    linked: number;
    created: number;
    enriched: number;
    unchanged: number;
    needsReview: number;
  };
  results: CrmFilingItemResult[];
};

export type CrmFilingHintsInput = {
  profileHints?: Partial<Pick<CrmProfile, 'needs' | 'cityPort' | 'cycle' | 'nextAction' | 'nextFollowup'>>;
  tierHint?: CrmActiveTier | null;
  customerNameHint?: string | null;
  stageHint?: CrmOpportunityStage | null;
  followupDraft?: {
    summary: string;
    detail: string;
    evidenceRefs?: CrmFilingEvidenceRef[];
    evidenceExcerpts?: CrmFilingEvidenceExcerpt[];
  } | null;
  tagIds?: string[];
  evidenceRefs?: CrmFilingEvidenceRef[];
  evidenceExcerpts?: CrmFilingEvidenceExcerpt[];
};

export type CrmFilingRequest = {
  scopeMode: CrmFilingScopeMode;
  threadId?: string;
  threadIds?: string[];
  accountIds?: string[];
  opId?: string;
  hintsByThread?: Record<string, CrmFilingHintsInput>;
};
