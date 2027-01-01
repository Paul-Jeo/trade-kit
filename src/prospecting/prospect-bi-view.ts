import {
  DOSSIER_DIMENSIONS,
  PROSPECT_BUCKETS,
  type ContactEvent,
  type FollowupQueue,
  type LeadSummary,
  type OutreachFields,
  type OutreachGate,
  type OutreachGateCode,
  type ProspectAnalyticsSummary,
  type ProspectBatchSummary,
  type ProspectBucket,
  type ProspectContactLog,
  type ProspectFollowup,
  type ProspectOutreachDraft,
  type ProspectSource,
} from '../prospect-types.ts';
import {isValidOutreachEmail, permanentStop} from '../prospect-rules.ts';
import {
  PROSPECT_BUCKET_META,
  computeBucketReconciliation,
  sourceModeLabel,
} from './prospecting-state.ts';
import {
  OUTREACH_GATE_LABELS,
  applyLiveCompanyAndContactOverlay,
  summarizeOutreachGates,
} from './outreach-state.ts';

export const NINE_OUTREACH_GATE_ORDER: readonly OutreachGateCode[] = [
  'dnc',
  'historical_bounce',
  'unsubscribed_or_refused',
  'sender_company_mismatch',
  'dossier_not_eligible',
  'evidence_revoked',
  'over_commitment',
  'unresolved_placeholder',
  'missing_recipient_or_email',
];

export const NINE_OUTREACH_GATE_LABELS: Record<OutreachGateCode, string> = {
  ...OUTREACH_GATE_LABELS,
  dossier_not_eligible: '背调四维核实资格',
  evidence_revoked: '关键证据未撤销',
};

export interface NaturalBriefParseResult {
  rawGoal: string;
  market: string;
  product: string;
  customerType: string;
  exclude: string;
  projectName: string;
  query: string;
}

export const BRIEF_CUSTOMER_TYPES = [
  '经销商',
  '系统集成商',
  'OEM 设备厂',
  '工程承包商',
  'MRO 服务商',
  '终端工厂',
  '进口商',
  '批发商',
] as const;

const KNOWN_MARKETS = [
  '越南', '菲律宾', '印尼', '印度尼西亚', '马来西亚', '泰国', '新加坡', '东南亚',
  '德国', '法国', '英国', '意大利', '西班牙', '荷兰', '波兰', '欧洲',
  '美国', '加拿大', '墨西哥', '巴西', '智利', '哥伦比亚', '秘鲁', '北美', '南美',
  '日本', '韩国', '澳大利亚', '新西兰', '阿联酋', '沙特', '中东', '印度', '南非', '土耳其',
  'Vietnam', 'Thailand', 'Indonesia', 'Malaysia', 'Philippines', 'Singapore',
  'Germany', 'France', 'UK', 'Spain', 'Italy', 'Netherlands', 'Poland',
  'USA', 'United States', 'Canada', 'Mexico', 'Brazil', 'Chile',
  'Japan', 'South Korea', 'Australia', 'UAE', 'Saudi Arabia', 'India', 'Turkey',
] as const;

export function parseNaturalLanguageBrief(rawGoal: string): NaturalBriefParseResult {
  const goal = rawGoal.trim();
  if (!goal) {
    return {
      rawGoal: '',
      market: '',
      product: '',
      customerType: '经销商',
      exclude: '',
      projectName: '',
      query: '',
    };
  }

  const excludeMatch = goal.match(/(?:排除|不要|剔除|不含|exclude(?:s|d)?|without)\s*[:：]?\s*([^。；;\n]+)/i);
  const exclude = (excludeMatch?.[1] ?? '').trim().replace(/[，,。.]+$/, '');

  const primaryClause = goal
    .replace(/(?:[，,；;。]\s*)?(?:排除|不要|剔除|不含|exclude(?:s|d)?|without)\s*[:：]?\s*[^。；;\n]+/gi, '')
    .replace(/^(?:请|帮我|帮忙|想要|想|寻找|找一下|找|搜一下|搜|搜索|查一下|查|开发|筛选|在)+/g, '')
    .split(/[。；;\n]/)[0]
    .trim();

  let market = '';
  const marketPrefixMatch = primaryClause.match(/^([\u4e00-\u9fa5A-Za-z\s]{1,20}?)(?:的|市场|地区)/);
  if (marketPrefixMatch?.[1]) {
    const candidate = marketPrefixMatch[1].trim();
    const matchedKnown = KNOWN_MARKETS.find(m => candidate.toLowerCase().includes(m.toLowerCase()));
    market = matchedKnown ?? candidate;
  }
  if (!market) {
    market = KNOWN_MARKETS.find(m => primaryClause.toLowerCase().includes(m.toLowerCase())) ?? '';
  }

  const matchedType = BRIEF_CUSTOMER_TYPES.find(t => primaryClause.includes(t));
  const customerType = matchedType ?? '经销商';

  let product = primaryClause;
  if (market) {
    const escapedMarket = market.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    product = product.replace(new RegExp(escapedMarket, 'i'), ' ');
  }
  product = product
    .replace(/^(?:的|市场|地区|在|\s)+/, '')
    .replace(/(?:市场|地区)?的/g, ' ');
  if (matchedType) {
    product = product.split(matchedType)[0];
  }
  product = product
    .replace(/\b(?:distributor|importer|wholesaler|supplier|buyers?)\b/gi, ' ')
    .replace(/[，,、]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const projectName = product
    ? (matchedType ? `${product}${matchedType}` : `${product}${customerType}`)
    : (market ? `${market}${customerType}` : goal.slice(0, 40));

  const query = [product, matchedType ?? '', market]
    .map(part => part.trim())
    .filter(Boolean)
    .join(' ')
    .slice(0, 200) || goal.slice(0, 200);

  return {
    rawGoal: goal,
    market,
    product,
    customerType,
    exclude,
    projectName,
    query,
  };
}

export interface NineGateEvaluation {
  gates: OutreachGate[];
  passed: number;
  blocked: number;
  total: number;
  allPassed: boolean;
  blockers: OutreachGate[];
}

export interface NineGateOverlayOptions {
  bounced?: boolean;
  unsubscribedOrRefused?: boolean;
}

export function buildNineOutreachGates(
  draft: ProspectOutreachDraft | null,
  lead: LeadSummary | null,
  form?: OutreachFields,
  currentCompanyId?: string,
  options?: NineGateOverlayOptions,
): NineGateEvaluation {
  const effectiveLead = lead ?? draft?.lead ?? null;
  const rawGates = draft
    ? (form
        ? applyLiveCompanyAndContactOverlay(draft.gates, form, currentCompanyId, effectiveLead?.dnc)
        : draft.gates)
    : [];
  const byCode = new Map<OutreachGateCode, OutreachGate>();
  for (const gate of rawGates) byCode.set(gate.code, gate);

  const dnc = Boolean(effectiveLead?.dnc);
  const liveBounced = Boolean(options?.bounced);
  const liveUnsubscribed = Boolean(options?.unsubscribedOrRefused);
  const dossierEligible = Boolean(
    effectiveLead &&
      effectiveLead.outreachEligibility.eligible &&
      DOSSIER_DIMENSIONS.every(d => effectiveLead.dimensions[d] === 'verified'),
  );
  const revokedGate = byCode.get('evidence_revoked');
  const dossierGate = byCode.get('dossier_not_eligible');
  const evidenceWasRevoked =
    revokedGate?.status === 'blocked' ||
    Boolean(draft?.status === 'invalidated' && draft.invalidatedReason && /撤销/.test(draft.invalidatedReason)) ||
    Boolean(effectiveLead?.outreachEligibility.reason && /撤销/.test(effectiveLead.outreachEligibility.reason));

  const recipientEmail = (form?.recipientEmail ?? draft?.recipientEmail ?? effectiveLead?.email ?? '').trim();
  const recipientName = (form?.recipientName ?? draft?.recipientName ?? effectiveLead?.contactPerson ?? '').trim();
  const liveLeadEmailMissing = Boolean(
    !form && effectiveLead && !isValidOutreachEmail((effectiveLead.email ?? '').trim()),
  );

  const fallbackGate = (code: OutreachGateCode, existing?: OutreachGate): OutreachGate =>
    existing ?? {
      code,
      status: draft ? 'passed' : 'blocked',
      reason: draft ? '服务端核查通过' : '生成草稿后由服务端实时校验',
    };

  const resolved: OutreachGate[] = NINE_OUTREACH_GATE_ORDER.map(code => {
    const existing = byCode.get(code);

    if (code === 'dnc') {
      if (dnc) return {code, status: 'blocked', reason: existing?.status === 'blocked' ? existing.reason : '已永久禁联，不能继续联系'};
      return existing ?? {code, status: 'passed', reason: '未命中禁联名单'};
    }
    if (code === 'historical_bounce') {
      if (liveBounced) return {code, status: 'blocked', reason: existing?.status === 'blocked' ? existing.reason : '该潜客或邮箱有硬退信记录，禁止继续发送'};
      return fallbackGate(code, existing);
    }
    if (code === 'unsubscribed_or_refused') {
      if (liveUnsubscribed || dnc) {
        return {
          code,
          status: 'blocked',
          reason: existing?.status === 'blocked'
            ? existing.reason
            : liveUnsubscribed
              ? '对方已退订或明确拒绝联系'
              : '已永久禁联，不能继续联系',
        };
      }
      return fallbackGate(code, existing);
    }
    if (code === 'dossier_not_eligible') {
      const ok = dossierEligible && !dnc && !evidenceWasRevoked && dossierGate?.status !== 'blocked';
      return {
        code,
        status: ok ? 'passed' : 'blocked',
        reason: ok
          ? dossierGate?.reason || '背调四维均已核实'
          : !dossierEligible || dnc
            ? effectiveLead?.outreachEligibility.reason || (dnc ? '已永久禁联，不能继续联系' : '背调四维尚未核实，缺有效证据')
            : dossierGate?.reason || '背调四维尚未核实，缺有效证据',
      };
    }
    if (code === 'evidence_revoked') {
      return {
        code,
        status: evidenceWasRevoked ? 'blocked' : 'passed',
        reason: evidenceWasRevoked
          ? revokedGate?.status === 'blocked'
            ? revokedGate.reason
            : draft?.invalidatedReason || effectiveLead?.outreachEligibility.reason || '关键证据已撤销，请重新核实'
          : revokedGate?.reason || '无关键证据撤销记录',
      };
    }
    if (code === 'missing_recipient_or_email') {
      if (!recipientName || !isValidOutreachEmail(recipientEmail) || liveLeadEmailMissing) {
        return {
          code,
          status: 'blocked',
          reason: existing?.status === 'blocked'
            ? existing.reason
            : liveLeadEmailMissing
              ? '最新潜客缺少已核实邮箱，目前仅可存内部草稿'
              : '缺少收件人或已核实邮箱，目前仅可存内部草稿',
        };
      }
      return existing ?? {code, status: 'passed', reason: '收件人和邮箱已核对'};
    }
    if (code === 'sender_company_mismatch') {
      const senderId = form?.senderCompanyId ?? draft?.senderCompanyId ?? '';
      if (!senderId || Boolean(currentCompanyId && senderId !== currentCompanyId)) {
        return {
          code,
          status: 'blocked',
          reason: existing?.status === 'blocked' ? existing.reason : '当前发件公司与草稿落款不一致，请先确认发件公司',
        };
      }
      return existing ?? {code, status: 'passed', reason: '发件公司有效且一致'};
    }
    if (code === 'unresolved_placeholder') {
      const subject = (form?.editedSubject ?? draft?.editedSubject ?? '').trim();
      const body = (form?.editedBody ?? draft?.editedBody ?? '').trim();
      if (!draft || !subject || !body) {
        return {code, status: 'blocked', reason: existing?.status === 'blocked' ? existing.reason : '尚未生成或补齐开发信主题与正文'};
      }
      return existing ?? {code, status: 'passed', reason: '主题与正文齐备'};
    }
    return fallbackGate(code, existing);
  });

  const summary = summarizeOutreachGates(resolved);
  return {
    gates: resolved,
    passed: summary.passed,
    blocked: summary.blocked,
    total: resolved.length,
    allPassed: summary.allPassed,
    blockers: summary.blockers,
  };
}

export interface LeadFollowupStopState {
  status: 'active' | 'completed' | 'stopped_dnc' | 'stopped_event' | 'none' | 'unavailable';
  reason: string;
  activeSteps: ('day_3' | 'day_7')[];
  day3DueAt: string | null;
  day7DueAt: string | null;
}

const CONTACT_EVENT_STOP_LABELS: Record<ContactEvent, string> = {
  replied: '对方已回复，自动停止 D3/D7 提醒',
  bounced: '邮箱硬退信，自动停止后续提醒',
  out_of_office: '对方休假中，已暂停提醒',
  unsubscribed: '对方已退订，永久禁联并停发',
  refused: '对方明确拒联，永久禁联并停发',
};

export interface KnownFollowupEvents {
  bounced?: boolean;
  replied?: boolean;
  unsubscribedOrRefused?: boolean;
}

export function deriveLeadFollowupStopState(
  lead: Pick<LeadSummary, 'id' | 'dnc' | 'hasReplied'>,
  followups: readonly Pick<ProspectFollowup, 'leadId' | 'stepKind' | 'status' | 'dueAt' | 'cancelReason'>[] | null,
  logs: readonly Pick<ProspectContactLog, 'leadId' | 'eventKind'>[] | null,
  knownEvents?: KnownFollowupEvents,
): LeadFollowupStopState {
  const followupsAvailable = followups !== null && logs !== null;
  const leadFollowups = followups ? followups.filter(f => f.leadId === lead.id) : [];
  const leadLogs = logs ? logs.filter(l => l.leadId === lead.id) : [];

  const day3 = leadFollowups.find(f => f.stepKind === 'day_3') ?? null;
  const day7 = leadFollowups.find(f => f.stepKind === 'day_7') ?? null;
  const day3DueAt = day3?.dueAt ?? null;
  const day7DueAt = day7?.dueAt ?? null;

  const permanentLog = leadLogs.find(
    l => l.eventKind === 'unsubscribed' || l.eventKind === 'refused',
  );
  if (lead.dnc || knownEvents?.unsubscribedOrRefused || permanentLog || leadFollowups.some(f => f.status === 'blocked_dnc')) {
    const reason = permanentLog && (permanentLog.eventKind === 'unsubscribed' || permanentLog.eventKind === 'refused')
      ? CONTACT_EVENT_STOP_LABELS[permanentLog.eventKind]
      : leadFollowups.find(f => f.cancelReason)?.cancelReason || '永久禁联，已停止所有提醒';
    return {status: 'stopped_dnc', reason, activeSteps: [], day3DueAt, day7DueAt};
  }

  const stopLog = leadLogs.find(
    l => l.eventKind === 'bounced' || l.eventKind === 'replied' || l.eventKind === 'out_of_office',
  );
  if (stopLog && (stopLog.eventKind === 'bounced' || stopLog.eventKind === 'replied' || stopLog.eventKind === 'out_of_office')) {
    return {
      status: 'stopped_event',
      reason: CONTACT_EVENT_STOP_LABELS[stopLog.eventKind],
      activeSteps: [],
      day3DueAt,
      day7DueAt,
    };
  }
  if (knownEvents?.bounced) {
    return {
      status: 'stopped_event',
      reason: CONTACT_EVENT_STOP_LABELS.bounced,
      activeSteps: [],
      day3DueAt,
      day7DueAt,
    };
  }
  if (lead.hasReplied || knownEvents?.replied) {
    return {
      status: 'stopped_event',
      reason: CONTACT_EVENT_STOP_LABELS.replied,
      activeSteps: [],
      day3DueAt,
      day7DueAt,
    };
  }

  if (!followupsAvailable) {
    return {
      status: 'unavailable',
      reason: '跟进数据暂不可用',
      activeSteps: [],
      day3DueAt: null,
      day7DueAt: null,
    };
  }

  const cancelled = leadFollowups.find(f => f.status === 'cancelled');
  if (cancelled && !leadFollowups.some(f => f.status === 'scheduled')) {
    return {
      status: 'stopped_event',
      reason: cancelled.cancelReason || '已自动停止后续提醒',
      activeSteps: [],
      day3DueAt,
      day7DueAt,
    };
  }

  const activeSteps = leadFollowups
    .filter(f => f.status === 'scheduled')
    .map(f => f.stepKind);
  if (activeSteps.length > 0) {
    return {
      status: 'active',
      reason: activeSteps.map(s => (s === 'day_3' ? 'D+3' : 'D+7')).join(' / ') + ' 待按期提醒',
      activeSteps,
      day3DueAt,
      day7DueAt,
    };
  }

  if (leadFollowups.length > 0 && leadFollowups.every(f => f.status === 'completed')) {
    return {
      status: 'completed',
      reason: 'D+3 / D+7 跟进已全部完成',
      activeSteps: [],
      day3DueAt,
      day7DueAt,
    };
  }

  return {status: 'none', reason: '尚未排定跟进提醒', activeSteps: [], day3DueAt, day7DueAt};
}

export interface CleaningBucketRow {
  bucket: ProspectBucket;
  label: string;
  description: string;
  count: number;
  tone: 'ok' | 'info' | 'warn' | 'danger' | 'muted';
}

const BUCKET_DESCRIPTIONS: Record<ProspectBucket, string> = {
  new_company: '有可识别的企业主体与公开出处，纳入潜客池',
  known_new_evidence: '已存在企业，本轮补充新的独立公开来源',
  unchanged: '与既有企业证据一致，无新增信息',
  duplicate: '同一企业名称、域名或邮箱已自动合并去重',
  excluded: '不符合画像、规则排除或命中永久禁联',
  pending_review: '来源间企业标识存在冲突或信息不足，待人工核对',
  error: '目标网页或来源接口读取异常，可核对后重试',
};

export interface CleaningBucketSummary {
  rawHitCount: number;
  sum: number;
  balanced: boolean;
  rows: CleaningBucketRow[];
}

export function summarizeCleaningBuckets(
  batch: Pick<ProspectBatchSummary, 'rawHitCount' | 'counts'>,
): CleaningBucketSummary {
  const rec = computeBucketReconciliation(batch.counts, batch.rawHitCount);
  const rows: CleaningBucketRow[] = PROSPECT_BUCKETS.map(bucket => {
    const meta = PROSPECT_BUCKET_META.find(m => m.id === bucket)!;
    return {
      bucket,
      label: meta.label,
      description: BUCKET_DESCRIPTIONS[bucket],
      count: batch.counts[bucket] ?? 0,
      tone: meta.tone,
    };
  });
  return {
    rawHitCount: batch.rawHitCount,
    sum: rec.sum,
    balanced: rec.balanced,
    rows,
  };
}

export function formatShanghaiDateKey(isoOrMs: string | number): string | null {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return null;
  const shifted = new Date(ms + 8 * 3_600_000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysToDateKey(dateKey: string, deltaDays: number): string {
  const [y, m, d] = dateKey.split('-').map(Number);
  const utc = Date.UTC(y, m - 1, d + deltaDays);
  const next = new Date(utc);
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`;
}

export function formatBiPercent(numerator: number, denominator: number): string {
  if (denominator <= 0 || !Number.isFinite(numerator)) return '—';
  const pct = Math.min(100, Math.max(0, (numerator / denominator) * 100));
  return `${pct.toFixed(1)}%`;
}

export type BiLeadMetricKey =
  | 'candidates'
  | 'listed'
  | 'verified'
  | 'contacted'
  | 'replied'
  | 'due'
  | 'review'
  | 'draft_pending'
  | 'bounced'
  | 'dnc'
  | 'converted';

export interface BiTrendDay {
  dateKey: string;
  shortLabel: string;
  contactedCount: number;
  repliedCount: number;
  contactedLeadIds: string[];
  repliedLeadIds: string[];
}

export interface BiSourceRow {
  source: ProspectSource;
  label: string;
  count: number;
  ratio: number;
  leadIds: string[];
}

export interface BiBatchRow {
  batch: ProspectBatchSummary;
  candidateCount: number;
  listedCount: number;
  verifiedCount: number;
  draftCount: number;
  contactedCount: number;
  repliedCount: number;
  stepIndex: 0 | 1 | 2 | 3 | 4;
  progress: number;
  statusLabel: string;
}

export interface ProspectBiView {
  selectedBatchId: string | null;
  scopedBatchCount: number;
  isEmpty: boolean;
  /** Deduplicated lead counts by metric key. */
  counts: {
    candidates: number;
    listed: number;
    verified: number;
    contacted: number;
    replied: number;
    due: number;
    day3Due: number;
    day7Due: number;
    review: number;
    draftPending: number;
    bounced: number;
    dnc: number;
    converted: number;
    /** Open/click tracking pixels are not wired in backend -> always null ('—'). */
    opened: null;
    clicked: null;
  };
  /** Null when contacted === 0 -> display '—'. */
  replyRate: number | null;
  replyRateLabel: string;
  contactCoverageLabel: string;
  /** Lead IDs per metric for drilldown modals / navigation. */
  leadIdsByMetric: Record<BiLeadMetricKey, string[]>;
  /** 4-step river funnel (monotonic over deduplicated cohort). */
  funnel: [
    {key: 'candidates'; label: string; count: number; stepRatioLabel: string},
    {key: 'listed'; label: string; count: number; stepRatioLabel: string},
    {key: 'verified'; label: string; count: number; stepRatioLabel: string},
    {key: 'contacted'; label: string; count: number; stepRatioLabel: string},
  ];
  /** 7-day contact & reply trend grouped by first contact day from followups.logs. */
  trendDays: BiTrendDay[];
  /** Deduplicated first-source distribution. */
  sourceBreakdown: BiSourceRow[];
  /** Real batch task table rows. */
  batchRows: BiBatchRow[];
  /** Team scope is intentionally disabled until backend multi-member permissions exist. */
  teamScopeAvailable: false;
}

export interface ProspectBiInput {
  batches: readonly ProspectBatchSummary[];
  leads: readonly LeadSummary[];
  drafts: readonly ProspectOutreachDraft[];
  followupsQueue: FollowupQueue | null;
  analytics: ProspectAnalyticsSummary | null;
  selectedBatchId?: string | null;
  nowMs?: number;
}

function isLeadDossierVerified(lead: LeadSummary): boolean {
  return (
    Boolean(lead.outreachEligibility.eligible) &&
    DOSSIER_DIMENSIONS.every(d => lead.dimensions[d] === 'verified')
  );
}

function isPendingConfirmableDraft(draft: ProspectOutreachDraft | null | undefined): boolean {
  return Boolean(
    draft &&
      (draft.status === 'internal_draft' ||
        draft.status === 'ready_for_manual_send' ||
        draft.status === 'ready_to_send' ||
        draft.status === 'send_failed'),
  );
}

function isContactEventSentKind(kind: ProspectContactLog['eventKind']): boolean {
  return kind === 'manual_first_touch' || kind === 'auto_sent';
}

export function buildProspectBiView(input: ProspectBiInput): ProspectBiView {
  const {
    batches,
    leads,
    drafts,
    followupsQueue,
    analytics,
    selectedBatchId = null,
    nowMs = Date.now(),
  } = input;

  const batchById = new Map<string, ProspectBatchSummary>();
  for (const b of batches) batchById.set(b.id, b);

  const scopedBatches = selectedBatchId
    ? batches.filter(b => b.id === selectedBatchId)
    : [...batches];

  // Deduplicate active leads by lead.id within scope.
  const leadById = new Map<string, LeadSummary>();
  for (const lead of leads) {
    if (lead.status !== 'active') continue;
    if (selectedBatchId && lead.sourceBatchId !== selectedBatchId) continue;
    if (!leadById.has(lead.id)) leadById.set(lead.id, lead);
  }
  const scopedLeads = [...leadById.values()];

  const draftByLeadId = new Map<string, ProspectOutreachDraft>();
  for (const draft of drafts) {
    if (leadById.has(draft.leadId)) draftByLeadId.set(draft.leadId, draft);
  }

  const allLogs = followupsQueue?.logs ?? [];
  const allFollowups = followupsQueue?.followups ?? [];

  const firstContactMsByLead = new Map<string, number>();
  const repliedLeadSet = new Set<string>();
  const bouncedLeadSet = new Set<string>();
  const dncLeadSet = new Set<string>();

  for (const log of allLogs) {
    if (!leadById.has(log.leadId)) continue;
    if (isContactEventSentKind(log.eventKind)) {
      const ms = Date.parse(log.occurredAt || log.createdAt);
      if (Number.isFinite(ms)) {
        const prev = firstContactMsByLead.get(log.leadId);
        if (prev === undefined || ms < prev) firstContactMsByLead.set(log.leadId, ms);
      } else if (!firstContactMsByLead.has(log.leadId)) {
        firstContactMsByLead.set(log.leadId, NaN);
      }
    } else if (log.eventKind === 'replied') {
      repliedLeadSet.add(log.leadId);
    } else if (log.eventKind === 'bounced') {
      bouncedLeadSet.add(log.leadId);
    } else if (log.eventKind !== 'manual_first_touch' && log.eventKind !== 'auto_sent' && permanentStop(log.eventKind)) {
      dncLeadSet.add(log.leadId);
    }
  }

  for (const item of analytics?.repliedLeads ?? []) {
    if (leadById.has(item.leadId)) repliedLeadSet.add(item.leadId);
  }
  for (const item of analytics?.bouncedLeads ?? []) {
    if (leadById.has(item.leadId)) bouncedLeadSet.add(item.leadId);
  }

  const leadIdsByMetric: Record<BiLeadMetricKey, string[]> = {
    candidates: [],
    listed: [],
    verified: [],
    contacted: [],
    replied: [],
    due: [],
    review: [],
    draft_pending: [],
    bounced: [],
    dnc: [],
    converted: [],
  };

  const contactedLeadSet = new Set<string>();
  const verifiedLeadSet = new Set<string>();
  const listedLeadSet = new Set<string>();

  for (const lead of scopedLeads) {
    leadIdsByMetric.candidates.push(lead.id);
    const draft = draftByLeadId.get(lead.id) ?? null;

    // Drafts (internal_draft / ready_for_manual_send / ready_to_send / sending / send_failed / invalidated)
    // are strictly NOT counted as contacted.
    const isContacted =
      firstContactMsByLead.has(lead.id) ||
      Boolean(lead.hasContacted) ||
      draft?.status === 'sent' ||
      draft?.status === 'manually_sent' ||
      lead.outreachStatus === 'sent' ||
      lead.outreachStatus === 'manually_sent';

    if (isContacted) {
      contactedLeadSet.add(lead.id);
      leadIdsByMetric.contacted.push(lead.id);
    }

    const isListed = !lead.ignored || isContacted;
    if (isListed) {
      listedLeadSet.add(lead.id);
      leadIdsByMetric.listed.push(lead.id);
    }

    const liveVerified = isLeadDossierVerified(lead);
    const isVerifiedForFunnel = isListed && (liveVerified || isContacted);
    if (isVerifiedForFunnel) {
      verifiedLeadSet.add(lead.id);
      leadIdsByMetric.verified.push(lead.id);
    }

    const isDnc = Boolean(lead.dnc) || dncLeadSet.has(lead.id);
    if (isDnc) leadIdsByMetric.dnc.push(lead.id);

    const isBounced = bouncedLeadSet.has(lead.id);
    if (isBounced) leadIdsByMetric.bounced.push(lead.id);

    const isReplied = Boolean(lead.hasReplied) || repliedLeadSet.has(lead.id);
    if (isReplied) {
      repliedLeadSet.add(lead.id);
      leadIdsByMetric.replied.push(lead.id);
    }

    if (lead.linkedCrmCustomerId || lead.crmCustomerId) {
      leadIdsByMetric.converted.push(lead.id);
    }

    if (!lead.ignored && !isDnc && !isContacted && !liveVerified) {
      leadIdsByMetric.review.push(lead.id);
    }

    const draftPending =
      !isContacted && !isDnc && !lead.ignored && liveVerified && isPendingConfirmableDraft(draft);
    if (draftPending) {
      leadIdsByMetric.draft_pending.push(lead.id);
    }
  }

  // Due followups: scheduled and not stopped/dnc/replied/bounced.
  const dueLeadSet = new Set<string>();
  const day3LeadSet = new Set<string>();
  const day7LeadSet = new Set<string>();
  for (const fu of allFollowups) {
    if (!leadById.has(fu.leadId)) continue;
    const lead = leadById.get(fu.leadId)!;
    if (fu.status !== 'scheduled' || fu.stopped || lead.dnc || repliedLeadSet.has(fu.leadId) || bouncedLeadSet.has(fu.leadId)) {
      continue;
    }
    dueLeadSet.add(fu.leadId);
    if (fu.stepKind === 'day_3') day3LeadSet.add(fu.leadId);
    if (fu.stepKind === 'day_7') day7LeadSet.add(fu.leadId);
  }
  leadIdsByMetric.due = [...dueLeadSet];

  // 7-day contact & reply trend grouped by first contact day (Shanghai calendar) from followups.logs.
  const contactByDay = new Map<string, string[]>();
  const replyByDay = new Map<string, string[]>();
  let latestContactDay: string | null = null;

  for (const [leadId, ms] of firstContactMsByLead.entries()) {
    if (!Number.isFinite(ms)) continue;
    const dayKey = formatShanghaiDateKey(ms);
    if (!dayKey) continue;
    if (!latestContactDay || dayKey > latestContactDay) latestContactDay = dayKey;
    const bucket = contactByDay.get(dayKey) ?? [];
    bucket.push(leadId);
    contactByDay.set(dayKey, bucket);
    if (repliedLeadSet.has(leadId)) {
      const rBucket = replyByDay.get(dayKey) ?? [];
      rBucket.push(leadId);
      replyByDay.set(dayKey, rBucket);
    }
  }

  const todayKey = formatShanghaiDateKey(nowMs) ?? '2027-01-01';
  let anchorKey = todayKey;
  if (latestContactDay) {
    const sevenDaysBeforeToday = addDaysToDateKey(todayKey, -6);
    if (latestContactDay < sevenDaysBeforeToday || latestContactDay > todayKey) {
      anchorKey = latestContactDay;
    }
  }

  const trendDays: BiTrendDay[] = Array.from({length: 7}, (_, idx) => {
    const dateKey = addDaysToDateKey(anchorKey, idx - 6);
    const contactedLeadIds = contactByDay.get(dateKey) ?? [];
    const repliedLeadIds = replyByDay.get(dateKey) ?? [];
    return {
      dateKey,
      shortLabel: `${dateKey.slice(5, 7)}/${dateKey.slice(8, 10)}`,
      contactedCount: contactedLeadIds.length,
      repliedCount: repliedLeadIds.length,
      contactedLeadIds,
      repliedLeadIds,
    };
  });

  // Deduplicated source breakdown (each lead attributed to its first effective source).
  const sourceMap = new Map<ProspectSource, string[]>();
  for (const lead of scopedLeads) {
    const batch = batchById.get(lead.sourceBatchId);
    const source: ProspectSource =
      lead.sourceTypes?.[0] ?? batch?.effectiveSource ?? batch?.sourceMode ?? 'public_web';
    const arr = sourceMap.get(source) ?? [];
    arr.push(lead.id);
    sourceMap.set(source, arr);
  }
  const totalScoped = scopedLeads.length;
  const sourceBreakdown: BiSourceRow[] = [...sourceMap.entries()]
    .map(([source, ids]) => ({
      source,
      label: sourceModeLabel(source),
      count: ids.length,
      ratio: totalScoped > 0 ? ids.length / totalScoped : 0,
      leadIds: ids,
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN'));

  // Per-batch task table rows.
  const allLeadsByBatch = new Map<string, LeadSummary[]>();
  for (const lead of leads) {
    if (lead.status !== 'active') continue;
    const arr = allLeadsByBatch.get(lead.sourceBatchId) ?? [];
    arr.push(lead);
    allLeadsByBatch.set(lead.sourceBatchId, arr);
  }
  const allDraftByLead = new Map<string, ProspectOutreachDraft>();
  for (const d of drafts) allDraftByLead.set(d.leadId, d);
  const allSentLeadSet = new Set<string>();
  const allRepliedLeadSet = new Set<string>();
  for (const log of allLogs) {
    if (isContactEventSentKind(log.eventKind)) allSentLeadSet.add(log.leadId);
    if (log.eventKind === 'replied') allRepliedLeadSet.add(log.leadId);
  }
  for (const item of analytics?.repliedLeads ?? []) allRepliedLeadSet.add(item.leadId);

  const batchRows: BiBatchRow[] = scopedBatches.map(batch => {
    const bLeads = allLeadsByBatch.get(batch.id) ?? [];
    const seen = new Set<string>();
    let candidateCount = 0;
    let listedCount = 0;
    let verifiedCount = 0;
    let draftCount = 0;
    let contactedCount = 0;
    let repliedCount = 0;

    for (const lead of bLeads) {
      if (seen.has(lead.id)) continue;
      seen.add(lead.id);
      candidateCount += 1;
      const draft = allDraftByLead.get(lead.id);
      const isContacted =
        allSentLeadSet.has(lead.id) ||
        Boolean(lead.hasContacted) ||
        draft?.status === 'sent' ||
        draft?.status === 'manually_sent' ||
        lead.outreachStatus === 'sent' ||
        lead.outreachStatus === 'manually_sent';
      const liveVerified = isLeadDossierVerified(lead);
      const isDnc = Boolean(lead.dnc) || dncLeadSet.has(lead.id);
      if (!lead.ignored || isContacted) listedCount += 1;
      if ((!lead.ignored || isContacted) && (liveVerified || isContacted)) verifiedCount += 1;
      if (!isContacted && !isDnc && !lead.ignored && liveVerified && isPendingConfirmableDraft(draft)) {
        draftCount += 1;
      }
      if (isContacted) contactedCount += 1;
      if (lead.hasReplied || allRepliedLeadSet.has(lead.id)) repliedCount += 1;
    }

    let stepIndex: 0 | 1 | 2 | 3 | 4 = 0;
    let statusLabel = '待筛选';
    if (contactedCount > 0) {
      stepIndex = 4;
      statusLabel = '监控中';
    } else if (verifiedCount > 0 && draftCount > 0) {
      stepIndex = 3;
      statusLabel = '待确认发送';
    } else if (verifiedCount > 0) {
      stepIndex = 2;
      statusLabel = '待写开发信';
    } else if (candidateCount > 0) {
      stepIndex = 1;
      statusLabel = '待背调核验';
    } else if (batch.rawHitCount === 0) {
      stepIndex = 0;
      statusLabel = batch.sourceMode === 'controlled_maps' ? '待 Maps 登记' : '暂无候选';
    }

    return {
      batch,
      candidateCount,
      listedCount,
      verifiedCount,
      draftCount,
      contactedCount,
      repliedCount,
      stepIndex,
      progress: contactedCount > 0 ? 5 : stepIndex + 1,
      statusLabel,
    };
  });

  const candidates = leadIdsByMetric.candidates.length;
  const listed = leadIdsByMetric.listed.length;
  const verified = leadIdsByMetric.verified.length;
  const contacted = leadIdsByMetric.contacted.length;
  const replied = leadIdsByMetric.replied.length;

  const replyRate = contacted > 0 ? Math.min(1, replied / contacted) : null;
  const replyRateLabel = replyRate === null ? '—' : formatBiPercent(replied, contacted);

  return {
    selectedBatchId,
    scopedBatchCount: scopedBatches.length,
    isEmpty: scopedBatches.length === 0 && candidates === 0,
    counts: {
      candidates,
      listed,
      verified,
      contacted,
      replied,
      due: dueLeadSet.size,
      day3Due: day3LeadSet.size,
      day7Due: day7LeadSet.size,
      review: leadIdsByMetric.review.length,
      draftPending: leadIdsByMetric.draft_pending.length,
      bounced: leadIdsByMetric.bounced.length,
      dnc: leadIdsByMetric.dnc.length,
      converted: leadIdsByMetric.converted.length,
      opened: null,
      clicked: null,
    },
    replyRate,
    replyRateLabel,
    contactCoverageLabel: formatBiPercent(contacted, candidates),
    leadIdsByMetric,
    funnel: [
      {key: 'candidates', label: '候选企业', count: candidates, stepRatioLabel: '同批去重'},
      {key: 'listed', label: '入清单', count: listed, stepRatioLabel: `上一步的 ${formatBiPercent(listed, candidates)}`},
      {key: 'verified', label: '背调通过', count: verified, stepRatioLabel: `上一步的 ${formatBiPercent(verified, listed)}`},
      {key: 'contacted', label: '已联系', count: contacted, stepRatioLabel: `上一步的 ${formatBiPercent(contacted, verified)}`},
    ],
    trendDays,
    sourceBreakdown,
    batchRows,
    teamScopeAvailable: false,
  };
}
