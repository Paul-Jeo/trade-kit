import type {
  BotDesktopSchedulerStatus,
  BotEffortLevel,
  BotPermissionMode,
  BotProviderId,
  BotReasoningEffort,
} from './bot-desktop-bridge.ts';
import type { ChatPlatform } from './chat-types.ts';
export type { BotDesktopSchedulerStatus };
import type {
  CrmAiSuggestion,
  CrmAuthorizedAccountScope,
  CrmEvidenceRef,
  CrmFilingCoverageScope,
  CrmFilingItemResult,
  CrmFilingScopeMode,
  CrmOpportunityStage,
  CrmProfile,
  CrmTagDefinition,
  CrmThreadSignal,
} from './crm-domain.ts';

export type BotAttachmentEvidence = Pick<CrmThreadSignal, 'platform' | 'accountId' | 'threadId'> & {
  kind: 'attachment';
  mediaId: string;
  messageId?: string;
};
export type BotChatEvidence = Extract<CrmEvidenceRef, { kind: 'message' }> | BotAttachmentEvidence;
export type BotReviewProfileHints = Pick<CrmProfile, 'needs' | 'cityPort' | 'cycle' | 'nextAction' | 'nextFollowup'>;
export type BotReviewFollowupDraft = {
  summary: string;
  detail: string;
  evidenceRefs: BotChatEvidence[];
  evidenceExcerpts: { quote: string; location: string }[];
};
export type BotReviewTagSuggestion = Omit<CrmAiSuggestion, 'evidenceRefs'> & {
  accountId: string;
  evidenceRefs: BotChatEvidence[];
  payload: {
    reason: string;
    quote: string;
    location: string;
    tagLabel: string;
    dimension: CrmTagDefinition['dimension'];
  };
};

export const BOT_LOCAL_EXTRACTOR_VERSION = 'crm-local-v2' as const;
export const BOT_SCHEMA_VERSION = 'crm-local-v2' as const;
export const BOT_ORDER_PREFILL_SCHEMA_VERSION = 'order-prefill-v1' as const;
export const BOT_ORDER_PREFILL_MAX_ITEMS = 20;
export const BOT_ORDER_PREFILL_MAX_BYTES = 16_384;
export const BOT_ORDER_PREFILL_TTL_HOURS = 24;
export const BOT_DEFAULT_LOCAL_TIME = '12:00' as const;
export const BOT_TIME_ZONE = 'Asia/Shanghai' as const;
export const BOT_MAX_APPROVED_ACCOUNTS = 16;
export const BOT_MAX_ALLOWED_DEVICES = 3;
export const BOT_MAX_BATCH_CANDIDATES = 15;
export const BOT_LEASE_SECONDS = 90;
export const BOT_RENEW_INTERVAL_MS = 25_000;
export const BOT_MAX_BATCH_HOLD_MS = 30 * 60 * 1000;
export const BOT_MAX_MODEL_INPUT_UTF8_BYTES = 24_000;
export const BOT_MAX_TAG_BUDGET_UTF8_BYTES = 6_000;
export const BOT_MAX_CONTEXT_ENVELOPE_UTF8_BYTES = 32_000;
export const BOT_MAX_COMMIT_BODY_BYTES = 32_768;
export const BOT_MAX_CONTROL_BODY_BYTES = 2_048;
export const BOT_DEFAULT_PERSONAL_AUTO_CAP = 15;
export const BOT_REVIEW_PAGE_LIMIT = 20;

export type BotKind = 'crm_daily' | 'order_prefill';
export type BotAttachmentMode = 'off' | 'authorized';
export type BotRunTrigger = 'manual' | 'scheduled';
export type BotRunState =
  | 'waiting_device'
  | 'leased'
  | 'retry_wait'
  | 'completed'
  | 'skipped_no_change'
  | 'needs_review'
  | 'failed'
  | 'cancelled'
  | 'expired';
export type BotJobStatus =
  | 'reserved'
  | 'prepared'
  | 'running'
  | 'completed'
  | 'failed'
  | 'skipped_up_to_date';
export type BotJobOrigin = 'legacy' | 'server_manual' | 'desktop_manual' | 'desktop_scheduled';

export type BotReleaseReason =
  | 'paused'
  | 'sleeping'
  | 'cancelled'
  | 'device_busy'
  | 'retry_later'
  | 'completed';

export type BotRenewStage = 'preparing' | 'running' | 'committing';

export interface BotApprovedAccount {
  accountId: string;
  aclEpoch: number;
  platform?: ChatPlatform;
  label?: string;
  displayPhone?: string;
}

export interface BotAllowedDevice {
  deviceId: string;
  fingerprintShort: string;
  label: string;
  boundAt: string;
  expiresAt: string;
  lastSeenAt: string | null;
}

export interface BotPolicy {
  kind: BotKind;
  enabled: boolean;
  localTime: string;
  timeZone: string;
  nextDueAt: string | null;
  version: number;
  approvedAccounts: BotApprovedAccount[];
  attachmentMode: BotAttachmentMode;
  allowedDevices: BotAllowedDevice[];
  dailyCap: number;
  updatedAt: string;
}

export interface BotPolicyPatch {
  kind?: BotKind;
  expectedVersion: number;
  enabled?: boolean;
  localTime?: string;
  approvedAccounts?: { accountId: string; aclEpoch: number }[];
  attachmentMode?: BotAttachmentMode;
  revokeDeviceId?: string;
  dailyCap?: number;
  desktopConfirmed?: boolean;
}

export interface BotOwnAccount {
  id: string;
  platform: ChatPlatform;
  label: string;
  displayPhone: string;
  status: 'pending' | 'active' | 'disabled';
  aclEpoch: number;
  approved: boolean;
  approvalStale: boolean;
}

export interface BotRunSummary {
  id: string;
  kind: BotKind;
  trigger: BotRunTrigger;
  slotKey: string;
  policyVersion: number;
  scheduledAt: string;
  cutoffAt: string | null;
  state: BotRunState;
  nextAttemptAt: string | null;
  leaseGeneration: number;
  holderDevice: string | null;
  leaseUntil: string | null;
  attempts: number;
  stepSeq: number;
  completedCount: number;
  skippedCount: number;
  failedCount: number;
  remainingCount: number;
  terminalReason: string;
  lastHeartbeatAt: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  targetThreadId: string | null;
}

export interface BotQuotaStatus {
  workspaceUsed: number;
  workspaceLimit: number;
  personalAutoUsed: number;
  personalAutoLimit: number;
  dayKey: string;
}

export interface BotWorkspaceKillSwitch {
  disabled: boolean;
  reason: string;
}

export interface BotMissedSlotNotice {
  slotKey: string;
  scheduledAt: string;
  message: string;
}

export interface BotMeResponse {
  policy: BotPolicy;
  ownAccounts: BotOwnAccount[];
  recentRuns: BotRunSummary[];
  activeRun: BotRunSummary | null;
  pendingReviewCount: number;
  quota: BotQuotaStatus;
  killSwitch: BotWorkspaceKillSwitch;
  missedSlotNotice: BotMissedSlotNotice | null;
  serverNow: string;
  schemaVersion: typeof BOT_SCHEMA_VERSION;
}

export interface BotCreateRunRequest {
  operationId: string;
  kind: BotKind;
  scopeMode?: CrmFilingScopeMode;
  threadId?: string;
  threadIds?: string[];
  accountIds?: string[];
  companyId?: string;
  autoSyncUnbound?: boolean;
  automationId?: string;
}

export interface BotCrmIntakeStats {
  totalThreads: number;
  matchedCustomers: number;
  createdCustomers: number;
  extractedThreads?: number;
  suggestionCount?: number;
}

export interface BotCreateRunResponse {
  run: BotRunSummary;
  deduplicated: boolean;
  intakeStats?: BotCrmIntakeStats | null;
  authorizedAccounts?: CrmAuthorizedAccountScope[];
  coverageScope?: CrmFilingCoverageScope;
  filingResults?: CrmFilingItemResult[];
}

export interface BotRegisterDeviceResponse {
  device: BotAllowedDevice;
  deviceToken: string;
  policyVersion: number;
}

export interface BotClaimResponse {
  runId: string;
  kind: BotKind;
  trigger: BotRunTrigger;
  slotKey: string;
  generation: number;
  leaseToken: string;
  leaseUntil: string;
  policyVersion: number;
  stepSeq: number;
  serverNow: string;
}

export interface BotRenewResponse {
  leaseUntil: string;
  generation: number;
  policyVersion: number;
  serverNow: string;
}

export type BotContextSource =
  | { messageId: string; direction: 'in' | 'out'; text: string }
  | { mediaId: string; filename: string; text: string };

export interface BotContextPayload {
  tags: { id: string; label: string }[];
  untrusted: BotContextSource[];
}

export type BotExtractContextSkipReason =
  | 'up_to_date'
  | 'no_valid_messages'
  | 'busy'
  | 'quota_exhausted'
  | 'scope_changed';

export type BotExtractContextResponse =
  | {
      status: 'preparing';
      operationId: string;
      retryAfterMs: number;
    }
  | {
      status: 'ready';
      stepSeq: number;
      jobId: string;
      threadId: string;
      customerId: string;
      accountId: string;
      expiresAt: string;
      contextDigest: string;
      schemaVersion: typeof BOT_SCHEMA_VERSION;
      payload: BotContextPayload;
      uncoveredScope: string[];
    }
  | {
      status: 'skipped';
      stepSeq: number;
      threadId: string;
      reason: BotExtractContextSkipReason;
    };

export interface BotStartJobResponse {
  jobId: string;
  status: 'running';
  startedAt: string;
  expiresAt: string;
}

export interface BotEvidencePointer {
  quote: string;
  messageId?: string | null;
  mediaId?: string | null;
}

export interface BotProfileHintField {
  value: string;
  quote: string;
  messageId?: string | null;
  mediaId?: string | null;
}

export interface BotLocalTagSuggestionInput {
  tagId: string;
  reason: string;
  quote: string;
  messageId?: string | null;
  mediaId?: string | null;
}

export interface BotLocalExtractionOutput {
  tagSuggestions: BotLocalTagSuggestionInput[];
  profileHints: {
    needs?: BotProfileHintField | null;
    cityPort?: BotProfileHintField | null;
    cycle?: BotProfileHintField | null;
    nextAction?: BotProfileHintField | null;
    nextFollowup?: BotProfileHintField | null;
  };
  stageHint: {
    stage: CrmOpportunityStage;
    quote: string;
    messageId?: string | null;
    mediaId?: string | null;
  } | null;
  followupDraft: {
    summary: string;
    detail: string;
    evidence: BotEvidencePointer[];
  } | null;
}

export interface BotCommitRequest {
  operationId: string;
  contextDigest: string;
  schemaVersion: typeof BOT_SCHEMA_VERSION;
  result: BotLocalExtractionOutput;
}

export interface BotCommitResponse {
  jobId: string;
  resultVersion: string;
  actionableCount: number;
  committedAt: string;
  deduplicated?: boolean;
}

export type BotReviewItemKind = 'tag_suggestion' | 'profile_hints' | 'stage_hint' | 'followup_draft';

export interface BotReviewItem {
  id: string;
  kind: BotReviewItemKind;
  sourceOrigin: BotJobOrigin;
  sourceLabel: string;
  jobId: string | null;
  accountId: string;
  platform: ChatPlatform;
  threadId: string;
  customerId: string;
  customerName: string;
  peerName: string;
  bindingEpoch: number;
  evidenceVersion: string;
  createdAt: string;
  tagSuggestion?: BotReviewTagSuggestion;
  profileHints?: BotReviewProfileHints;
  stageHint?: CrmOpportunityStage | null;
  followupDraft?: BotReviewFollowupDraft | null;
  uncoveredScope: string[];
  evidenceRefs?: BotChatEvidence[];
}

export interface BotReviewThreadGroup {
  groupKey: string;
  accountId: string;
  platform: ChatPlatform;
  threadId: string;
  customerId: string;
  customerName: string;
  peerName: string;
  bindingEpoch: number;
  latestAt: string;
  pendingCount: number;
  items: BotReviewItem[];
}

export interface BotReviewResponse {
  items: BotReviewItem[];
  groups: BotReviewThreadGroup[];
  pendingCount: number;
  nextCursor: string | null;
}

export interface BotCatalogBrief {
  id: string;
  label: string;
  dimension: CrmTagDefinition['dimension'];
}

export function isValidBotLocalTime(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function isValidBotOperationId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9._:-]{8,120}$/.test(value);
}

export function formatBotOriginLabel(origin: BotJobOrigin): string {
  if (origin === 'desktop_manual' || origin === 'desktop_scheduled') return '本机提交，待核对';
  return '服务端整理，待核对';
}

export interface BotOrderPrefillCatalogProduct {
  id: string;
  skuOrModel: string;
  name: string;
  unit: string;
  referencePrice: string;
  currency: string;
}

export interface BotOrderPrefillContextResponse {
  status: 'ready';
  runId: string;
  companyId: string;
  customerId: string;
  threadId: string;
  accountId: string;
  expiresAt: string;
  contextDigest: string;
  schemaVersion: typeof BOT_ORDER_PREFILL_SCHEMA_VERSION;
  payload: {
    companyCurrency: string;
    products: BotOrderPrefillCatalogProduct[];
    untrusted: BotContextSource[];
  };
  uncoveredScope: string[];
}

export interface BotOrderPrefillLocalItemInput {
  productRef?: string | null;
  skuOrModel?: string | null;
  name: string;
  spec?: string | null;
  quantity?: string | null;
  unit?: string | null;
  unitPrice?: string | null;
  quote: string;
  messageId?: string | null;
  mediaId?: string | null;
}

export interface BotOrderPrefillLocalOutput {
  currency?: string | null;
  incoterm?: string | null;
  payment?: string | null;
  leadTime?: string | null;
  items: BotOrderPrefillLocalItemInput[];
  missingInfo: string[];
  notes?: string | null;
}

export interface BotOrderPrefillItem {
  id: string;
  productRef: string | null;
  skuOrModel: string;
  name: string;
  spec: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  quoteOnly: true;
  priceConflict: string | null;
  quote: string;
  evidenceRefs: BotChatEvidence[];
}

export interface BotOrderPrefillPayload {
  currency: string;
  currencyConflict: string | null;
  incoterm: string;
  payment: string;
  leadTime: string;
  freight: string;
  discount: string;
  items: BotOrderPrefillItem[];
  missingInfo: string[];
  notes: string;
  uncoveredScope: string[];
}

export interface BotOrderPrefillProposal {
  runId: string;
  state: BotRunState;
  companyId: string;
  customerId: string;
  customerName: string;
  accountId: string;
  platform: ChatPlatform;
  threadId: string;
  peerName: string;
  reservedQuoteId: string;
  appliedQuoteId: string | null;
  appliedAt: string | null;
  expiresAt: string | null;
  expired: boolean;
  sourceDigest: string;
  sourceLabel: string;
  payload: BotOrderPrefillPayload | null;
  terminalReason: string;
  createdAt: string;
  updatedAt: string;
}

export interface BotOrderPrefillCommitRequest {
  operationId: string;
  contextDigest: string;
  schemaVersion: typeof BOT_ORDER_PREFILL_SCHEMA_VERSION;
  result: BotOrderPrefillLocalOutput;
}

export interface BotOrderPrefillCommitResponse {
  runId: string;
  reservedQuoteId: string;
  itemCount: number;
  expiresAt: string;
  committedAt: string;
  deduplicated?: boolean;
}

export interface BotPrefillsListResponse {
  proposals: BotOrderPrefillProposal[];
}

export interface BotSilentFollowupHint {
  id: string;
  dayKey: string;
  customerId: string;
  customerName: string;
  tier: 'A' | 'B' | 'C' | null;
  silentDays: number | null;
  dueFollowup: boolean;
  nextFollowup: string | null;
  nextAction: string | null;
  reason: string;
  threadId: string | null;
  accountId: string | null;
  platform: ChatPlatform | null;
}

export interface BotSilentFollowupsResponse {
  dayKey: string;
  hints: BotSilentFollowupHint[];
}

export type BotAvatarKey = 'robot' | 'sparkle' | 'briefcase' | 'chat' | 'file' | 'globe';
export type BotPresetKind = 'custom' | 'crm';

export type BotLookAroundEvery = '10m' | '15m' | '30m' | '2h' | '4h' | 'daily';

export interface BotLookAroundSetting {
  on: boolean;
  every: BotLookAroundEvery;
  weekdaysOnly: boolean;
  focus: string;
  activeFrom?: string;
  activeTo?: string;
  timeZone?: string;
}

export interface BotTidyUpSetting {
  on: boolean;
  every: 'night' | 'weekly';
  at: string;
  autoApplyLowRisk?: boolean;
}

export interface BotNotificationSettings {
  muted: boolean;
  onFinish: boolean;
  onNeedYou: boolean;
}

export const DEFAULT_BOT_NOTIFICATIONS: Readonly<BotNotificationSettings> = {
  muted: false,
  onFinish: true,
  onNeedYou: true,
};

import {
  BOT_CORE_LEGACY_MODULE_KEYS,
  BOT_CORE_MAX_ACCOUNT_IDS,
  BOT_CORE_MAX_COMPANY_IDS,
  BOT_CORE_MAX_GRANTS_BYTES,
  BOT_CORE_MODULE_KEYS,
  FULL_ACCESS_BOT_CORE_GRANTS,
  LEGACY_DEFAULT_BOT_CORE_GRANTS,
  botCoreGrantsExpand,
  cloneBotCoreGrants,
  isLegacyCoreGrantsRecord,
  normalizeBotCoreGrants,
  validateBotCoreGrants,
  type BotCoreGrantsInput,
  type BotCoreGrantsV2,
  type BotCoreLegacyModuleKey,
  type BotCoreModuleKey,
  type BotCoreModules,
  type BotCoreWriteMode,
} from './bot-grants.ts';

export {
  BOT_CORE_LEGACY_MODULE_KEYS,
  BOT_CORE_MAX_ACCOUNT_IDS,
  BOT_CORE_MAX_COMPANY_IDS,
  BOT_CORE_MAX_GRANTS_BYTES,
  BOT_CORE_MODULE_KEYS,
  FULL_ACCESS_BOT_CORE_GRANTS,
  LEGACY_DEFAULT_BOT_CORE_GRANTS,
  botCoreGrantsExpand,
  cloneBotCoreGrants,
  isLegacyCoreGrantsRecord,
  normalizeBotCoreGrants,
  validateBotCoreGrants,
  type BotCoreGrantsInput,
  type BotCoreGrantsV2,
  type BotCoreLegacyModuleKey,
  type BotCoreModuleKey,
  type BotCoreModules,
  type BotCoreWriteMode,
};

export const DEFAULT_BOT_SKILL_IDS: readonly string[] = [
  'vela-builtin-vela-browser',
  'vela-builtin-vela-crm-analyst',
  'vela-builtin-vela-followup-strategist',
  'vela-builtin-vela-quote-assistant',
];

export const DEFAULT_BOT_PERMISSION_MODE: BotPermissionMode = 'full-access';

export type BotCoreGrants = BotCoreGrantsInput;

/** Historical non-escalated default for empty/legacy rows. */
export const DEFAULT_BOT_CORE_GRANTS: Readonly<BotCoreGrantsV2> = LEGACY_DEFAULT_BOT_CORE_GRANTS;

/** Preserve the existing modules for new Bots and keep prospecting opt-in. */
export const NEW_BOT_CORE_GRANTS: Readonly<BotCoreGrantsV2> = {
  ...FULL_ACCESS_BOT_CORE_GRANTS,
  modules: {...FULL_ACCESS_BOT_CORE_GRANTS.modules, prospecting: false},
};

export interface BotProfile {
  id: string;
  name: string;
  description: string;
  avatar: BotAvatarKey;
  presetKind: BotPresetKind;
  agent: BotProviderId;
  model: string;
  reasoningEffort: BotReasoningEffort;
  effort?: BotEffortLevel | null;
  thinkingEnabled?: boolean;
  permissionMode?: BotPermissionMode;
  autoSyncUnbound?: boolean;
  lookAround?: BotLookAroundSetting;
  tidyUp?: BotTidyUpSetting;
  notifications?: BotNotificationSettings;
  coreGrants?: BotCoreGrants;
  enabledSkillIds?: string[];
  workspacePath?: string | null;
  docRevision?: number;
  profileVersion?: number;
  scopeVersion?: number;
  paused: boolean;
  soul: string;
  memory: string;
  enabledMcpIds: string[];
  capabilities: {
    crmSync: boolean;
    orderPrefill: boolean;
    browserAutomation?: boolean;
  };
  createdAt: string;
  updatedAt: string;
}

export type BotDocKind = 'soul' | 'memory';

export interface BotDocHistoryEntry {
  revision: number;
  kind: BotDocKind;
  body: string;
  changedAt: string;
  reason: string;
  opId: string;
}

export interface BotDocPatchRequest {
  expectedDocRevision: number;
  opId: string;
  kind: BotDocKind;
  body: string;
  reason?: string;
}

export interface BotDocPatchResponse {
  bot: BotProfile;
  docRevision: number;
  deduplicated?: boolean;
}

export type BotTaskKind = 'look_around' | 'tidy_up' | 'custom_prompt' | 'reply_draft' | 'silent_activate';

export type BotTaskRunState =
  | 'waiting_device'
  | 'leased'
  | 'retry_wait'
  | 'completed'
  | 'skipped_no_change'
  | 'needs_review'
  | 'failed'
  | 'cancelled'
  | 'expired';

export interface BotTaskClaim {
  runId: string;
  botId: string;
  kind: BotTaskKind;
  sourceId: string;
  slotKey: string;
  trigger: 'scheduled' | 'manual' | 'event';
  generation: number;
  leaseToken: string;
  leaseUntil: string;
  configVersion: number;
  policyVersion: number;
  scopeVersion: number;
  docRevision: number;
  serverNow: string;
  payload?: Record<string, unknown>;
}

export type BotDispatchClaimResponse =
  | { track: 'legacy'; lease: BotClaimResponse; nextCheckAt?: string }
  | { track: 'task'; task: BotTaskClaim; nextCheckAt?: string }
  | { track: 'idle'; nextCheckAt?: string };

export type BotDecisionKind =
  | 'crm_propose'
  | 'memory_tidy'
  | 'orders_prefill_request'
  | 'decision_propose';

export type BotDecisionState =
  | 'pending'
  | 'applied'
  | 'rejected'
  | 'superseded'
  | 'expired'
  | 'cancelled';

export interface BotDecisionRecord {
  id: string;
  botId: string;
  kind: BotDecisionKind;
  state: BotDecisionState;
  version: number;
  reason: string;
  payload: Record<string, unknown>;
  sourceVersions: Record<string, unknown>;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  receiptRef: string | null;
}

export interface BotResolveDecisionRequest {
  action: 'approve' | 'reject';
  expectedVersion: number;
  opId: string;
}

export interface BotResolveDecisionResponse {
  decision: BotDecisionRecord;
  receiptRef: string | null;
  deduplicated?: boolean;
}

export type BotInboxSourceKind =
  | 'crm_suggestion'
  | 'crm_job_item'
  | 'order_prefill'
  | 'reply_reminder'
  | 'silent_outbox'
  | 'decision';

export interface BotInboxItem {
  key: string;
  sourceKind: BotInboxSourceKind;
  sourceId: string;
  subKind: string;
  sourceVersion: string;
  botId?: string | null;
  severity: 'info' | 'warn' | 'high';
  priority: number;
  title: string;
  summary: string;
  occurredAt: string;
  expiresAt: string | null;
  readAt: string | null;
  evidenceRefs: BotChatEvidence[];
  meta: Record<string, unknown>;
}

export interface BotInboxResponse {
  items: BotInboxItem[];
  totalPending: number;
  counts: {
    crm: number;
    prefill: number;
    reply: number;
    decision: number;
  };
  nextCursor: string | null;
}

export type ChatTakeoverMode = 'off' | 'draft_only' | 'auto_guarded';

export type ChatTakeoverDeliveryChannel = 'draft_only' | 'browser_native' | 'official_api';

export interface ChatSilentActivationPolicy {
  enabled: boolean;
  silentDays: number;
  dailyTime: string;
  autoSendAfterMinutes: number;
}

export interface ChatTakeoverPolicy {
  delaySeconds: number;
  cooldownHours: number;
  maxPerHour: number;
  maxPerDay: number;
  weekdaysOnly: boolean;
  activeFrom: string;
  activeTo: string;
  timeZone: string;
  fallbackGreetingOnly: boolean;
  deliveryChannel?: ChatTakeoverDeliveryChannel;
  batchPreGenerate?: boolean;
  idleThresholdSeconds?: number;
  jitterMinSeconds?: number;
  jitterMaxSeconds?: number;
  guardCommercialRisk?: boolean;
  allowAutoSwitchChat?: boolean;
  silentActivation?: ChatSilentActivationPolicy;
}

export interface BotAccountTakeoverConfig {
  accountId: string;
  platform: ChatPlatform;
  label: string;
  displayPhone: string;
  takeoverMode: ChatTakeoverMode;
  takeoverBotId: string | null;
  takeoverVersion: number;
  takeoverPolicy: ChatTakeoverPolicy;
  officialChannelReady: boolean;
  browserAutoReady?: boolean;
}

export type BotAutoSendSourceKind = 'reply_reminder' | 'silent_outbox';

export type BotAutoSendLifecycleStatus =
  | 'scheduled'
  | 'sent'
  | 'blocked_risk'
  | 'dispatched_unconfirmed'
  | 'unknown'
  | 'cancelled';

export interface BotTakeoverDraftMeta {
  zhReference: string;
  evidenceRefs: BotChatEvidence[];
  riskFlags: string[];
  confidence: 'high' | 'medium' | 'low';
  generatedByBotId: string;
  generatedAt: string;
  policyVersion: number;
  scheduledSendAt?: string | null;
  deliveryChannel?: ChatTakeoverDeliveryChannel;
  autoSendEligible?: boolean;
  autoSendStatus?: BotAutoSendLifecycleStatus;
  autoSendReason?: string;
  sentAt?: string | null;
}

export interface BotBrowserAutoSendCandidate {
  sourceKind: BotAutoSendSourceKind;
  id: string;
  botId: string;
  accountId: string;
  platform: ChatPlatform;
  waJid: string;
  threadId: string;
  peerJid: string;
  peerName: string;
  customerId: string | null;
  draftText: string;
  zhReference: string;
  language: string;
  draftVersion: number;
  activityEpoch: number;
  dueAt: string;
  riskFlags: string[];
  takeoverPolicy: ChatTakeoverPolicy;
}

export interface BotBrowserAutoSendResultReport {
  sourceKind: BotAutoSendSourceKind;
  expectedDraftVersion: number;
  expectedActivityEpoch: number;
  outcome: 'sent' | 'blocked_risk' | 'dispatched_unconfirmed' | 'unknown' | 'failed';
  code?: string;
  reason?: string;
  sentAt?: string;
}

export interface BotSilentOutboxItem {
  id: string;
  botId: string;
  accountId: string;
  platform: ChatPlatform;
  threadId: string;
  customerId: string;
  peerJid: string;
  peerName: string;
  draftText: string;
  zhReference: string;
  language: string;
  riskFlags: string[];
  status: 'draft_ready' | 'auto_sent' | 'cancelled' | 'needs_review' | 'failed';
  scheduledSendAt: string;
  activityEpoch: number;
  version: number;
  autoSendStatus?: BotAutoSendLifecycleStatus;
  autoSendReason?: string;
  createdAt: string;
}

export const BOT_CONTEXT_SCOPE_KINDS = [
  'chat',
  'customer',
  'order',
  'product',
  'prospecting',
  'page',
  'glossary',
  'kb',
  'settings',
] as const;

export type BotContextScopeKind = (typeof BOT_CONTEXT_SCOPE_KINDS)[number];

const BOT_CONTEXT_SCOPE_RE =
  /^(chat|customer|order|product|prospecting|page|glossary|kb|settings):[A-Za-z0-9._:/-]{1,160}$/;

export function normalizeBotContextScopeKey(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.includes('\0')) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 180 || !BOT_CONTEXT_SCOPE_RE.test(trimmed)) return null;
  return trimmed;
}

export function isValidBotContextScopeKey(raw: unknown): raw is string {
  return normalizeBotContextScopeKey(raw) !== null;
}

export interface BotChatThread {
  id: string;
  botId: string;
  title: string;
  isHome: boolean;
  contextScopeKey?: string | null;
  codexThreadId: string | null;
  lastMessagePreview: string;
  lastMessageAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BotAutomationResultNote {
  automationId: string;
  automationName: string;
  botName: string;
  runId: string;
  trigger: 'schedule' | 'manual' | 'event';
  outcome: 'running' | 'finished' | 'skipped' | 'failed';
  result: string;
  at: string;
  readWith?: string | null;
  stats?: BotCrmIntakeStats | null;
}

export interface BotChatAttachmentMeta {
  name: string;
  mimeType: string;
  size: number;
}

export interface BotChatMessage {
  id: string;
  botId: string;
  chatId: string;
  role: 'user' | 'assistant' | 'system' | 'automation_result';
  content: string;
  status: 'done' | 'error' | 'cancelled' | 'running';
  automationResult?: BotAutomationResultNote | null;
  attachments?: BotChatAttachmentMeta[];
  createdAt: string;
}

export interface BotAutomation {
  id: string;
  botId: string;
  name: string;
  prompt: string;
  kind: 'crm_daily' | 'custom_prompt';
  scheduleKind: 'daily' | 'manual' | 'interval';
  localTime: string;
  intervalMinutes?: number | null;
  configVersion?: number;
  runIfChanged?: boolean;
  enabled: boolean;
  running?: boolean;
  activeRunId?: string | null;
  lastRunAt: string | null;
  lastStatus: string;
  createdAt: string;
  updatedAt: string;
}

export interface BotWorkspaceResponse {
  bots: BotProfile[];
  chats: BotChatThread[];
  automations: BotAutomation[];
}

export const BOT_AUTOMATION_PREAMBLE_LIMITS = {
  perResult: 400,
  maxResults: 10,
  total: 4_000,
} as const;

function clipText(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, Math.max(0, max - 1)).join('').trimEnd()}…` : text;
}

/**
 * Orca-aligned unread automation result preamble injected ahead of the user's next Home Chat turn.
 * Matches Orca `automationResultsPreamble`: oldest first, 400 chars/result, max 10, <= 4000 chars total.
 */
export function buildAutomationResultsPreamble(
  notes: readonly BotAutomationResultNote[],
  formatTime: (iso: string) => string = iso => iso.slice(11, 16) || iso,
): string {
  const unread = notes
    .filter(n => n.outcome !== 'running' && !n.readWith)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (unread.length === 0) return '';
  const { perResult, maxResults, total } = BOT_AUTOMATION_PREAMBLE_LIMITS;
  const verbOf = (outcome: BotAutomationResultNote['outcome']): string =>
    outcome === 'finished' ? '已完成' : outcome === 'skipped' ? '已跳过' : '未能完成';
  const head = `[自你上次回复以来，本对话收到了 ${unread.length} 条自动化运行结果。你尚未读取它们，用户已在对话中看到对应卡片：`;
  const lines = unread.slice(-maxResults).map(note => {
    const body = clipText(note.result.replace(/\s+/g, ' ').trim() || verbOf(note.outcome), perResult);
    return `- ${formatTime(note.at)}，${note.automationName}（${verbOf(note.outcome)}）：${body}`;
  });
  const compose = (): string => {
    const earlier = unread.length - lines.length;
    return [head, ...(earlier > 0 ? [`+ 另有 ${earlier} 条更早的结果`] : []), ...lines].join('\n');
  };
  while (compose().length + 1 > total && lines.length > 1) {
    lines.shift();
  }
  return `${clipText(compose(), total - 1)}]`;
}

/** Orca-aligned automation row ranking: failed → running → enabled scheduled (soonest) → enabled manual → paused. */
export function rankBotAutomations(automations: readonly BotAutomation[]): BotAutomation[] {
  const rankOf = (a: BotAutomation): number => {
    if (a.enabled && /失败|错误|未能完成|failed/i.test(a.lastStatus)) return 0;
    if (a.running) return 1;
    if (!a.enabled) return 4;
    return a.scheduleKind === 'daily' || a.scheduleKind === 'interval' ? 2 : 3;
  };
  return automations
    .map((item, idx) => ({ item, idx }))
    .sort((a, b) => {
      const ra = rankOf(a.item);
      const rb = rankOf(b.item);
      if (ra !== rb) return ra - rb;
      if (ra === 2 && a.item.localTime !== b.item.localTime) {
        return a.item.localTime.localeCompare(b.item.localTime);
      }
      return a.idx - b.idx;
    })
    .map(entry => entry.item);
}

export const BOT_QUICK_FIELDS = {
  chat: ['customerId'], crm: ['needs', 'cityPort', 'cycle', 'nextAction'],
  orders: ['condition', 'terms'], kb: ['topic', 'searchAliases'],
} as const;
export type BotQuickModule = keyof typeof BOT_QUICK_FIELDS;
export interface BotQuickTarget {
  targetModule: BotQuickModule;
  objectId: string;
  companyId?: string; // Required for knowledge base entries.
}
export interface BotQuickActionRequest extends BotQuickTarget {
  managerBotId: string;
  specialistBotId: string;
  changes: Record<string, string>;
}
export interface BotFieldDiff {
  field: string;
  before: string | null;
  after: string;
  action: 'add' | 'fill_empty' | 'update' | 'conflict';
  protectedByManual: boolean;
}
export interface BotDiffPreview extends BotQuickTarget {
  previewId: string;
  expiresAt: string;
  diff: BotFieldDiff[];
}
export interface BotOrchestrationStepInput extends BotQuickTarget {
  specialistBotId: string;
  actionKind: 'inspect' | 'preview';
  changes?: Record<string, string>;
}
export interface BotCreatePlanRequest {
  opId: string;
  managerBotId: string;
  chatId: string;
  contextScopeKey?: string | null;
  goal: string;
  budgetLimit: number; // Each attempt, including a retry, consumes one unit.
  maxDepth: number;
  steps: BotOrchestrationStepInput[];
}
export interface BotOrchestrationStep {
  stepIndex: number;
  input: BotOrchestrationStepInput;
  output: {missingFields: string[]} | BotDiffPreview | null;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped';
  errorMessage: string | null;
  attemptCount: number;
  retryable: boolean;
  startedAt: string | null;
  finishedAt: string | null;
}
export interface BotOrchestrationPlan extends Omit<BotCreatePlanRequest, 'steps' | 'opId'> {
  id: string;
  status: 'draft' | 'awaiting_approval' | 'approved' | 'running' | 'partial_failed' | 'completed' | 'rejected' | 'cancelled';
  decisionId: string;
  approvedBy: string | null;
  approvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  steps: BotOrchestrationStep[];
}
export interface BotPendingDecisions {count: number; decisions: BotDecisionRecord[]}
