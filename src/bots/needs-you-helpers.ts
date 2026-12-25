import {CRM_STAGE_LABELS} from '../crm-domain.ts';
import type {
  BotAutoSendLifecycleStatus,
  BotAutoSendSourceKind,
  BotDecisionRecord,
  BotInboxItem,
  BotOrderPrefillProposal,
  BotReviewItem,
  BotSilentFollowupHint,
  BotTakeoverDraftMeta,
  ChatTakeoverDeliveryChannel,
} from '../bot-types.ts';
import {extractPlanIdFromPayload} from '../shared/bot-orchestration-state.ts';
import {computeSimpleLineDiff, describeDecisionKind, describeRiskFlag, type SimpleDiffLine} from './bots-layout.ts';

export type NeedsYouFilter = 'all' | 'crm' | 'reply' | 'prefill' | 'decision';

export interface NeedsYouCounts {
  all: number;
  crm: number;
  reply: number;
  prefill: number;
  decision: number;
}

export interface ReplyDraftView {
  key: string;
  sourceKind: BotAutoSendSourceKind;
  reminderId: string;
  sourceVersion: string;
  accountId: string | null;
  waJid: string | null;
  peerJid: string | null;
  activityEpoch: number;
  customerName: string;
  peerName: string;
  platform: string | null;
  threadId: string | null;
  dueAt: string | null;
  scheduledSendAt: string | null;
  deliveryChannel: ChatTakeoverDeliveryChannel | null;
  autoSendEligible: boolean;
  autoSendStatus: BotAutoSendLifecycleStatus | null;
  autoSendReason: string;
  draftVersion: number;
  overdueLabel: string;
  draftText: string;
  zhReference: string;
  language: string;
  riskLabels: string[];
  evidenceQuotes: string[];
  occurredAt: string;
}

export interface DecisionPreviewLine {
  label: string;
  detail: string;
}

export interface DecisionView {
  key: string;
  id: string;
  kind: BotDecisionRecord['kind'];
  kindLabel: string;
  planId: string | null;
  version: number;
  title: string;
  reason: string;
  lines: DecisionPreviewLine[];
  detailsLoaded: boolean;
  memoryDiff?: SimpleDiffLine[];
  proposedMemory?: string;
  evidenceQuotes: string[];
  occurredAt: string;
  expiresAt: string;
  severity: 'info' | 'warn' | 'high';
}

export function crmReviewCardKey(item: Pick<BotReviewItem, 'id' | 'kind'>): string {
  return item.kind === 'tag_suggestion' ? `crm_suggestion:${item.id}` : `crm_job_item:${item.id}`;
}

export function mergeInboxPages(
  existing: readonly BotInboxItem[],
  incoming: readonly BotInboxItem[],
): BotInboxItem[] {
  const seen = new Set<string>();
  const merged: BotInboxItem[] = [];
  for (const item of [...existing, ...incoming]) {
    const dedupeKey = `${item.key}:${item.sourceVersion}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    merged.push(item);
  }
  return merged;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asNonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asFiniteInt(value: unknown, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? Math.floor(num) : fallback;
}

const VALID_DELIVERY_CHANNELS = new Set<ChatTakeoverDeliveryChannel>([
  'draft_only',
  'browser_native',
  'official_api',
]);

const VALID_AUTOSEND_STATUSES = new Set<BotAutoSendLifecycleStatus>([
  'scheduled',
  'sent',
  'blocked_risk',
  'dispatched_unconfirmed',
  'unknown',
  'cancelled',
]);

function asDeliveryChannel(value: unknown): ChatTakeoverDeliveryChannel | null {
  return typeof value === 'string' && VALID_DELIVERY_CHANNELS.has(value as ChatTakeoverDeliveryChannel)
    ? (value as ChatTakeoverDeliveryChannel)
    : null;
}

function asAutoSendStatus(value: unknown): BotAutoSendLifecycleStatus | null {
  return typeof value === 'string' && VALID_AUTOSEND_STATUSES.has(value as BotAutoSendLifecycleStatus)
    ? (value as BotAutoSendLifecycleStatus)
    : null;
}

function extractEvidenceQuotes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const quotes: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      quotes.push(item.trim());
      continue;
    }
    const obj = asRecord(item);
    const quote = asNonEmptyString(obj.quote) || asNonEmptyString(obj.excerpt) || asNonEmptyString(obj.text);
    if (quote) quotes.push(quote);
  }
  return quotes.slice(0, 3);
}

export function extractReplyDraftView(item: BotInboxItem): ReplyDraftView {
  const meta = asRecord(item.meta);
  const draftMeta = asRecord(meta.draftMeta) as Partial<BotTakeoverDraftMeta> & Record<string, unknown>;
  const sourceKind: BotAutoSendSourceKind =
    item.sourceKind === 'silent_outbox' ? 'silent_outbox' : 'reply_reminder';
  const customerName =
    asNonEmptyString(meta.customerName) ||
    asNonEmptyString(meta.peerName) ||
    asNonEmptyString(item.title) ||
    '未命名客户';
  const peerName = asNonEmptyString(meta.peerName);
  const platform = asNonEmptyString(meta.platform) || null;
  const threadId = asNonEmptyString(meta.threadId) || null;
  const accountId = asNonEmptyString(meta.accountId) || null;
  const waJid = asNonEmptyString(meta.waJid) || null;
  const peerJid = asNonEmptyString(meta.peerJid) || null;
  const activityEpoch = Math.max(0, asFiniteInt(meta.activityEpoch, 0));
  const draftVersion = Math.max(1, asFiniteInt(meta.draftVersion ?? Number.parseInt(item.sourceVersion, 10), 1));

  const dueAt = asNonEmptyString(meta.dueAt) || asNonEmptyString(item.occurredAt) || null;
  const scheduledSendAt =
    asNonEmptyString(meta.scheduledSendAt) ||
    asNonEmptyString(draftMeta.scheduledSendAt) ||
    (sourceKind === 'silent_outbox' ? asNonEmptyString(item.occurredAt) : '') ||
    null;
  const deliveryChannel =
    asDeliveryChannel(meta.deliveryChannel) ?? asDeliveryChannel(draftMeta.deliveryChannel);
  const autoSendStatus =
    asAutoSendStatus(meta.autoSendStatus) ?? asAutoSendStatus(draftMeta.autoSendStatus);
  const autoSendReason =
    asNonEmptyString(meta.autoSendReason) || asNonEmptyString(draftMeta.autoSendReason);
  const rawEligible =
    typeof meta.autoSendEligible === 'boolean'
      ? meta.autoSendEligible
      : typeof draftMeta.autoSendEligible === 'boolean'
        ? draftMeta.autoSendEligible
        : false;
  const autoSendEligible =
    rawEligible && (autoSendStatus === null || autoSendStatus === 'scheduled');

  const overdueMinutes =
    typeof meta.overdueMinutes === 'number' && Number.isFinite(meta.overdueMinutes) && meta.overdueMinutes > 0
      ? Math.round(meta.overdueMinutes)
      : null;
  const silentDays =
    typeof meta.silentDays === 'number' && Number.isFinite(meta.silentDays) && meta.silentDays > 0
      ? Math.round(meta.silentDays)
      : null;
  const overdueLabel =
    sourceKind === 'silent_outbox'
      ? (silentDays !== null ? `沉默 ${silentDays} 天待激活` : '沉默客户激活')
      : overdueMinutes !== null
        ? `已超时 ${overdueMinutes} 分钟`
        : '超过 10 分钟未回复';

  const draftText =
    asNonEmptyString(meta.draftText) ||
    asNonEmptyString(meta.text) ||
    asNonEmptyString(item.summary);
  const zhReference =
    asNonEmptyString(meta.zhReference) ||
    asNonEmptyString(draftMeta.zhReference);
  const language = asNonEmptyString(meta.language);

  const rawFlags = Array.isArray(meta.riskFlags)
    ? meta.riskFlags
    : Array.isArray(draftMeta.riskFlags)
      ? draftMeta.riskFlags
      : [];
  const riskLabels = rawFlags
    .map(f => (typeof f === 'string' ? describeRiskFlag(f) : ''))
    .filter(Boolean);

  const evidenceQuotes = extractEvidenceQuotes(meta.evidenceExcerpts ?? meta.evidence ?? item.evidenceRefs);

  return {
    key: item.key,
    sourceKind,
    reminderId: item.sourceId,
    sourceVersion: item.sourceVersion,
    accountId,
    waJid,
    peerJid,
    activityEpoch,
    customerName,
    peerName,
    platform,
    threadId,
    dueAt,
    scheduledSendAt,
    deliveryChannel,
    autoSendEligible,
    autoSendStatus,
    autoSendReason,
    draftVersion,
    overdueLabel,
    draftText,
    zhReference,
    language,
    riskLabels: [...new Set(riskLabels)],
    evidenceQuotes,
    occurredAt: item.occurredAt,
  };
}

export function formatDecisionView(
  decision: BotDecisionRecord,
  inboxMatch?: BotInboxItem | null,
  options?: {
    detailsLoaded?: boolean;
    currentMemory?: string;
    companiesById?: ReadonlyMap<string, string>;
  },
): DecisionView {
  const payload = asRecord(decision.payload);
  const lines: DecisionPreviewLine[] = [];
  let memoryDiff: SimpleDiffLine[] | undefined;
  let proposedMemory: string | undefined;

  if (decision.kind === 'crm_propose') {
    const changes = Array.isArray(payload.changes) ? payload.changes : [];
    for (const rawChange of changes) {
      const ch = asRecord(rawChange);
      const kind = asNonEmptyString(ch.kind);
      const customerLabel = asNonEmptyString(ch.customerName) || asNonEmptyString(ch.customerId);
      if (kind === 'followup') {
        const detailText = asNonEmptyString(ch.detail);
        lines.push({
          label: '新增跟进',
          detail: `${customerLabel ? `${customerLabel} · ` : ''}${asNonEmptyString(ch.summary) || '登记跟进记录'}${detailText ? `（${detailText}）` : ''}`,
        });
      } else if (kind === 'profile') {
        const parts = [
          asNonEmptyString(ch.needs) ? `需求：${asNonEmptyString(ch.needs)}` : '',
          asNonEmptyString(ch.cityPort) ? `地区/港口：${asNonEmptyString(ch.cityPort)}` : '',
          asNonEmptyString(ch.cycle) ? `周期：${asNonEmptyString(ch.cycle)}` : '',
          asNonEmptyString(ch.nextAction) ? `下一步：${asNonEmptyString(ch.nextAction)}` : '',
          asNonEmptyString(ch.nextFollowup) ? `下次跟进：${asNonEmptyString(ch.nextFollowup)}` : '',
        ].filter(Boolean);
        lines.push({
          label: '更新画像',
          detail: `${customerLabel ? `${customerLabel} · ` : ''}${parts.join('，') || '更新客户信息'}`,
        });
      } else if (kind === 'tag') {
        lines.push({
          label: '关联标签',
          detail: `${customerLabel ? `${customerLabel} · ` : ''}${asNonEmptyString(ch.tagLabel) || asNonEmptyString(ch.tagId)}`,
        });
      } else if (kind === 'stage') {
        const stage = asNonEmptyString(ch.stage);
        const stageText = (stage && (CRM_STAGE_LABELS as Record<string, string>)[stage]) || stage;
        const opp = asNonEmptyString(ch.opportunityId);
        lines.push({
          label: '调整阶段',
          detail: `${customerLabel ? `${customerLabel} · ` : ''}${opp ? `商机 ${opp} ` : ''}推进至 ${stageText}`,
        });
      }
    }
  } else if (decision.kind === 'memory_tidy') {
    const edits = Array.isArray(payload.edits) ? payload.edits : [];
    for (const rawEdit of edits) {
      const ed = asRecord(rawEdit);
      const verb = asNonEmptyString(ed.verb);
      const fact = asNonEmptyString(ed.fact) || asNonEmptyString(ed.text);
      if (fact) {
        lines.push({
          label: verb === 'remove' ? '移除记忆' : verb === 'update' ? '更新记忆' : '新增记忆',
          detail: fact,
        });
      }
    }
    const summary = asNonEmptyString(payload.summary);
    if (summary && lines.length === 0) {
      lines.push({label: '整理说明', detail: summary});
    }
    const nextMem = typeof payload.memory === 'string' ? payload.memory : '';
    if (nextMem) {
      proposedMemory = nextMem;
      const baseRev = typeof payload.baseRevision === 'number' ? `基于 v${payload.baseRevision}，` : '';
      lines.push({label: '拟写入记忆', detail: `${baseRev}共 ${nextMem.length} 字（可在下方核对完整差异与全文）`});
      memoryDiff = computeSimpleLineDiff(options?.currentMemory ?? '', nextMem);
    }
  } else if (decision.kind === 'orders_prefill_request') {
    const reason = asNonEmptyString(payload.reason) || decision.reason;
    const customerName = asNonEmptyString(payload.customerName);
    const companyId = asNonEmptyString(payload.companyId);
    const companyLabel = companyId ? (options?.companiesById?.get(companyId) || companyId) : '';
    const threadId = asNonEmptyString(payload.threadId);
    if (customerName) lines.push({label: '客户', detail: customerName});
    if (companyLabel) lines.push({label: '归属公司', detail: companyLabel});
    if (threadId) lines.push({label: '来源单聊', detail: threadId});
    if (reason) lines.push({label: '预填原因', detail: reason});
  } else {
    const planIdFromPayload = extractPlanIdFromPayload(payload);
    if (planIdFromPayload) {
      const stepCount = asFiniteInt(payload.stepCount, 0);
      const budgetLimit = asFiniteInt(payload.budgetLimit, 0);
      if (stepCount > 0) {
        lines.push({
          label: '编排规模',
          detail: `共 ${stepCount} 步${budgetLimit > 0 ? `，预算上限 ${budgetLimit} 次` : ''}`,
        });
      }
    }
    const summary = asNonEmptyString(payload.summary);
    if (summary) lines.push({label: '详情', detail: summary});
  }

  const planId = extractPlanIdFromPayload(payload);
  const title =
    asNonEmptyString(payload.topic) ||
    asNonEmptyString(inboxMatch?.title) ||
    asNonEmptyString(decision.reason) ||
    (planId ? '总管编排计划' : describeDecisionKind(decision.kind));

  const evidenceQuotes = [
    ...extractEvidenceQuotes(payload.evidenceExcerpts),
    ...extractEvidenceQuotes(payload.evidence),
    ...extractEvidenceQuotes(inboxMatch?.evidenceRefs),
  ].slice(0, 3);

  const rawSeverity = asNonEmptyString(payload.severity) || inboxMatch?.severity || 'info';
  const severity: 'info' | 'warn' | 'high' =
    rawSeverity === 'high' ? 'high' : rawSeverity === 'warn' ? 'warn' : 'info';

  const detailsLoaded = options?.detailsLoaded !== false;

  return {
    key: inboxMatch?.key ?? `decision:${decision.id}`,
    id: decision.id,
    kind: decision.kind,
    kindLabel: planId ? '编排计划' : describeDecisionKind(decision.kind),
    planId,
    version: decision.version,
    title,
    reason: decision.reason,
    lines,
    detailsLoaded,
    ...(memoryDiff ? {memoryDiff} : {}),
    ...(proposedMemory !== undefined ? {proposedMemory} : {}),
    evidenceQuotes,
    occurredAt: decision.createdAt,
    expiresAt: decision.expiresAt,
    severity,
  };
}

export function computeNeedsYouCounts(params: {
  reviewItems: readonly BotReviewItem[];
  silentHints: readonly BotSilentFollowupHint[];
  prefills: readonly BotOrderPrefillProposal[];
  extraPrefillItems: readonly BotInboxItem[];
  replyDrafts: readonly ReplyDraftView[];
  decisions: readonly DecisionView[];
}): NeedsYouCounts {
  const crm = params.reviewItems.length + params.silentHints.length;
  const reply = params.replyDrafts.length;
  const prefill = params.prefills.length + params.extraPrefillItems.length;
  const decision = params.decisions.length;
  return {
    all: crm + reply + prefill + decision,
    crm,
    reply,
    prefill,
    decision,
  };
}

export function mergeNeedsYouItems(params: {
  botId: string;
  botMemory?: string;
  companiesById?: ReadonlyMap<string, string>;
  inboxItems: readonly BotInboxItem[];
  decisions: readonly BotDecisionRecord[];
  prefills: readonly BotOrderPrefillProposal[];
  dismissedKeys: ReadonlySet<string>;
}): {
  replyDrafts: ReplyDraftView[];
  decisionViews: DecisionView[];
  extraPrefillItems: BotInboxItem[];
} {
  const inboxByDecisionId = new Map<string, BotInboxItem>();
  const replyDrafts: ReplyDraftView[] = [];
  const extraPrefillItems: BotInboxItem[] = [];
  const existingPrefillIds = new Set(params.prefills.map(p => p.runId));

  for (const item of params.inboxItems) {
    if (params.dismissedKeys.has(item.key)) continue;
    if (item.sourceKind === 'reply_reminder' || item.sourceKind === 'silent_outbox') {
      if (!item.botId || item.botId === params.botId) {
        replyDrafts.push(extractReplyDraftView(item));
      }
    } else if (item.sourceKind === 'order_prefill') {
      if (!existingPrefillIds.has(item.sourceId)) {
        extraPrefillItems.push(item);
      }
    } else if (item.sourceKind === 'decision') {
      inboxByDecisionId.set(item.sourceId, item);
    }
  }

  const seenDecisionIds = new Set<string>();
  const decisionViews: DecisionView[] = [];
  for (const d of params.decisions) {
    if (d.state !== 'pending') continue;
    if (d.botId && d.botId !== params.botId) continue;
    const match = inboxByDecisionId.get(d.id) ?? null;
    const key = match?.key ?? `decision:${d.id}`;
    if (params.dismissedKeys.has(key)) continue;
    const inboxVersion = match ? Number.parseInt(match.sourceVersion, 10) : NaN;
    const versionMatches = !match || !Number.isFinite(inboxVersion) || inboxVersion === d.version;
    seenDecisionIds.add(d.id);
    decisionViews.push(
      formatDecisionView(d, match, {
        detailsLoaded: versionMatches,
        currentMemory: params.botMemory,
        companiesById: params.companiesById,
      }),
    );
  }

  // Fallback: if an inbox decision item wasn't in the decisions list yet, surface it with approval disabled until details load
  for (const [id, item] of inboxByDecisionId) {
    if (seenDecisionIds.has(id)) continue;
    if (item.botId && item.botId !== params.botId) continue;
    const meta = asRecord(item.meta);
    const version =
      typeof meta.version === 'number' && Number.isSafeInteger(meta.version)
        ? meta.version
        : Number.parseInt(item.sourceVersion, 10) || 1;
    const kind = (
      item.subKind === 'crm_propose' ||
      item.subKind === 'memory_tidy' ||
      item.subKind === 'orders_prefill_request' ||
      item.subKind === 'decision_propose'
        ? item.subKind
        : 'decision_propose'
    ) as BotDecisionRecord['kind'];
    decisionViews.push(
      formatDecisionView(
        {
          id,
          botId: item.botId || params.botId,
          kind,
          state: 'pending',
          version,
          reason: item.summary || item.title,
          payload: meta,
          sourceVersions: {},
          createdAt: item.occurredAt,
          expiresAt: item.expiresAt ?? '',
          decidedAt: null,
          receiptRef: null,
        },
        item,
        {
          detailsLoaded: false,
          currentMemory: params.botMemory,
          companiesById: params.companiesById,
        },
      ),
    );
  }

  return {replyDrafts, decisionViews, extraPrefillItems};
}
