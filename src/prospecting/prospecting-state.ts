import {
  changeExclusion,
  identityKeys,
  officialMapsUrl,
  publicWebUrl,
  reconcile,
  researchInput,
} from '../prospect-rules.ts';
import type {
  MapsEntry,
  MapsReviewInput,
  ProspectBucket,
  ProspectCounts,
  ProspectHit,
  ProspectSource,
  ResearchInput,
  RestoreAction,
} from '../prospect-types.ts';

export const PROSPECTING_PRIMARY_TABS = [
  {
    id: 'overview',
    label: '获客概览',
    emptyTitle: '还没有搜客任务',
    emptyDesc: '用一句话描述想找的客户，也可以先做市场调研。',
  },
  {
    id: 'leads',
    label: '搜客',
    emptyTitle: '还没有找客批次',
    emptyDesc: '可检索公开网页、海关公开资料与 Google Maps 公开摘要，并按 7 桶对账与受控 Maps 人工核对。',
  },
  {
    id: 'flow',
    label: '自动流获客',
    emptyTitle: '还没有可推进的搜客任务',
    emptyDesc: '将获客、背调、定制开发信、9 项门禁发送与数据监控串联在同一工作区。',
  },
  {
    id: 'dossier',
    label: '搜客清单',
    emptyTitle: '还没有可背调的潜客',
    emptyDesc: '在「搜客」添加企业后，可按地区和来源筛选、核对证据、批量起草或转入 CRM。',
  },
  {
    id: 'followups',
    label: '线索跟进',
    emptyTitle: '还没有 +3 / +7 跟进提醒',
    emptyDesc: '发出开发信并登记状态后，系统按上海工作日排定 D+3 / D+7 跟进，并在回信、退信或退订拒联时立即停发。',
  },
] as const;

export const PROSPECTING_AUX_TABS = [
  {
    id: 'research',
    label: '市场调研',
    emptyTitle: '还没有市场研究报告',
    emptyDesc: '只需填写产品名称即可启动研究，系统会列出候选 HS 编码与核验方向，供你切换口径与留存版本。',
  },
  {
    id: 'outreach',
    label: '首封开发信',
    emptyTitle: '还没有可起草开发信的潜客',
    emptyDesc: '系统保存只读模型初稿与独立人工编辑稿并逐项核查发前门禁，供你复制或用绑定邮箱确认发送，绝不自动外发邮件。',
  },
] as const;

export const PROSPECTING_TABS = [
  ...PROSPECTING_PRIMARY_TABS,
  ...PROSPECTING_AUX_TABS,
] as const;

export type ProspectingPrimaryTabId = (typeof PROSPECTING_PRIMARY_TABS)[number]['id'];
export type ProspectingTabId = (typeof PROSPECTING_TABS)[number]['id'];

const TAB_ALIASES: Record<string, ProspectingTabId> = {
  overview: 'overview',
  home: 'overview',
  leads: 'leads',
  search: 'leads',
  flow: 'flow',
  auto: 'flow',
  autopilot: 'flow',
  dossier: 'dossier',
  list: 'dossier',
  followups: 'followups',
  follow: 'followups',
  research: 'research',
  outreach: 'outreach',
};

export function resolveProspectingTab(raw: string | null | undefined): ProspectingTabId {
  const clean = (raw ?? '').trim().toLowerCase();
  return TAB_ALIASES[clean] ?? 'overview';
}

export function resolveProspectingRouteTab(pathname: string, search = ''): ProspectingTabId {
  const clean = pathname.split(/[?#]/)[0].replace(/\/+$/, '').toLowerCase();
  if (clean.startsWith('/prospecting/')) {
    const segment = clean.slice('/prospecting/'.length).split('/')[0];
    if (segment) return resolveProspectingTab(segment);
  }
  return resolveProspectingTab(new URLSearchParams(search).get('tab'));
}

export function prospectingTabPath(tab: ProspectingTabId): string {
  return tab === 'overview' ? '/prospecting' : `/prospecting/${tab}`;
}

export interface ResearchDraft {
  productName: string;
  region: string;
  customerProfile: string;
  keywordsText: string;
}

export function parseKeywordsText(raw: string): string[] {
  const parts = raw
    .split(/[\n,，;；]+/)
    .map(item => item.trim())
    .filter(Boolean);
  return [...new Set(parts)];
}

export function validateResearchDraft(
  draft: ResearchDraft,
): {ok: true; input: ResearchInput} | {ok: false; error: string} {
  try {
    const input = researchInput({
      productName: draft.productName,
      region: draft.region,
      customerProfile: draft.customerProfile,
      keywords: parseKeywordsText(draft.keywordsText),
    });
    return {ok: true, input};
  } catch (err) {
    return {ok: false, error: err instanceof Error ? err.message : '请检查输入内容'};
  }
}

export const SOURCE_MODE_OPTIONS: readonly {
  id: ProspectSource;
  label: string;
  shortLabel: string;
  submitLabel: string;
}[] = [
  {id: 'agent_web', label: '互联网检索', shortLabel: '互联网', submitLabel: '一键找客'},
  {id: 'customs_public', label: '海关公开资料', shortLabel: '海关公开资料', submitLabel: '一键找客'},
  {id: 'google_maps', label: 'Google Maps 摘要', shortLabel: 'Google Maps', submitLabel: '一键找客'},
  {id: 'manual_import', label: '网址导入', shortLabel: '网址导入', submitLabel: '导入企业网页'},
  {id: 'public_web', label: '公开网页', shortLabel: '公开网页', submitLabel: '开始公开检索'},
  {id: 'optional_api', label: '专用服务', shortLabel: '专用服务', submitLabel: '开始检索'},
  {id: 'controlled_maps', label: '受控 Maps 人工核对', shortLabel: '受控 Maps', submitLabel: '新建 Maps 核对批次'},
];

export function searchProviderLabel(provider?: string | null): string {
  if (!provider) return '';
  const labels: Record<string, string> = {
    tavily: 'Tavily 海外搜索',
    serper: 'Serper Google 搜索',
    brave: 'Brave 搜索',
    mcp: 'MCP 扩展检索',
    duckduckgo: 'DuckDuckGo 海外搜索',
    bing_rss: 'Bing 公开检索',
    direct_url: '指定官网直连',
    manual_maps: '人工地图核对',
    optional_api: '专用检索接口',
    public_web: '公开网页',
    degraded: '免费搜索受限',
    unavailable: '检索不可用',
  };
  return labels[provider] ?? provider;
}

export function sourceModeLabel(mode: ProspectSource): string {
  return SOURCE_MODE_OPTIONS.find(item => item.id === mode)?.shortLabel ?? mode;
}

export function parsePublicUrlsText(
  raw: string,
): {ok: true; urls: string[]} | {ok: false; error: string} {
  const lines = raw
    .split(/[\r\n]+/)
    .map(line => line.trim())
    .filter(Boolean);
  if (lines.length > 12) {
    return {ok: false, error: '公开网页链接最多填写 12 条'};
  }
  const normalized: string[] = [];
  for (const line of lines) {
    try {
      const parsed = publicWebUrl(line);
      normalized.push(parsed.href);
    } catch (err) {
      return {ok: false, error: err instanceof Error ? err.message : '仅支持公开网页链接'};
    }
  }
  return {ok: true, urls: [...new Set(normalized)]};
}

export type BucketTone = 'ok' | 'info' | 'warn' | 'danger' | 'muted';

export interface BucketMeta {
  id: ProspectBucket;
  label: string;
  shortLabel: string;
  tone: BucketTone;
  secondary: boolean;
}

export const PROSPECT_BUCKET_META: readonly BucketMeta[] = [
  {id: 'new_company', label: '新增企业', shortLabel: '新增', tone: 'ok', secondary: false},
  {id: 'known_new_evidence', label: '已知企业新证据', shortLabel: '新证据', tone: 'info', secondary: false},
  {id: 'pending_review', label: '待核', shortLabel: '待核', tone: 'warn', secondary: false},
  {id: 'excluded', label: '排除', shortLabel: '排除', tone: 'danger', secondary: false},
  {id: 'unchanged', label: '无变化', shortLabel: '无变化', tone: 'muted', secondary: true},
  {id: 'duplicate', label: '重复', shortLabel: '重复', tone: 'muted', secondary: true},
  {id: 'error', label: '错误', shortLabel: '错误', tone: 'danger', secondary: true},
];

export const EQUATION_BUCKET_ORDER: readonly ProspectBucket[] = [
  'new_company',
  'known_new_evidence',
  'unchanged',
  'duplicate',
  'excluded',
  'pending_review',
  'error',
];

export type ProspectBucketFilter = 'all' | ProspectBucket;

export interface BucketPillItem {
  id: ProspectBucketFilter;
  label: string;
  count: number;
  isTotal: boolean;
  tone?: BucketTone;
}

export function bucketMetaById(bucket: ProspectBucket): BucketMeta {
  return PROSPECT_BUCKET_META.find(item => item.id === bucket) ?? PROSPECT_BUCKET_META[0];
}

export function getVisibleBucketPills(
  counts: ProspectCounts,
  rawHitCount: number,
  expanded: boolean,
): BucketPillItem[] {
  const pills: BucketPillItem[] = [
    {id: 'all', label: '原始命中', count: rawHitCount, isTotal: true},
  ];
  for (const meta of PROSPECT_BUCKET_META) {
    if (!expanded && meta.secondary) continue;
    pills.push({
      id: meta.id,
      label: meta.label,
      count: counts[meta.id] ?? 0,
      isTotal: false,
      tone: meta.tone,
    });
  }
  return pills;
}

export function computeBucketReconciliation(counts: ProspectCounts, rawHitCount: number): {
  sum: number;
  balanced: boolean;
  terms: {id: ProspectBucket; label: string; count: number}[];
} {
  const terms = EQUATION_BUCKET_ORDER.map(id => ({
    id,
    label: bucketMetaById(id).label,
    count: counts[id] ?? 0,
  }));
  const sum = terms.reduce((acc, item) => acc + item.count, 0);
  return {sum, balanced: sum === rawHitCount, terms};
}

export function filterHitsByBucket(
  hits: readonly ProspectHit[],
  filter: ProspectBucketFilter,
): ProspectHit[] {
  if (filter === 'all') return [...hits];
  return hits.filter(hit => hit.bucket === filter);
}

export function collapseSecondaryBucketFilter(
  activeFilter: ProspectBucketFilter,
): ProspectBucketFilter {
  if (activeFilter === 'all') return 'all';
  return bucketMetaById(activeFilter).secondary ? 'all' : activeFilter;
}

export function canRestoreExcludedHit(hit: ProspectHit): boolean {
  return hit.bucket === 'excluded' && !hit.hardExcluded && !hit.error && identityKeys(hit).length > 0;
}

export function canUndoRestoredHit(hit: ProspectHit): boolean {
  return hit.bucket === 'new_company' && hit.restoredFromExcluded;
}

export function transitionHitExclusion(
  hits: readonly ProspectHit[],
  hitId: string,
  action: RestoreAction,
  memberId: string,
  at: string,
  flags: {blocked?: boolean; conflict?: boolean} = {},
): {hits: ProspectHit[]; counts: ProspectCounts; updated: ProspectHit} {
  const index = hits.findIndex(item => item.id === hitId);
  if (index < 0) throw new Error('未找到该条命中记录');
  const updated = changeExclusion(
    hits[index],
    action,
    memberId,
    at,
    Boolean(flags.blocked),
    Boolean(flags.conflict),
  );
  const nextHits = hits.map((item, idx) => (idx === index ? updated : item));
  const counts = reconcile(nextHits.length, nextHits);
  return {hits: nextHits, counts, updated};
}

export function resolveMapsDrawerConcurrency({
  drawerRequested,
  globalBotOpen,
  isCompactConcurrentViewport,
}: {
  drawerRequested: boolean;
  globalBotOpen: boolean;
  isCompactConcurrentViewport: boolean;
}): {
  drawerVisible: boolean;
  yieldedByBot: boolean;
} {
  const yieldedByBot = drawerRequested && globalBotOpen && isCompactConcurrentViewport;
  return {
    drawerVisible: drawerRequested && !yieldedByBot,
    yieldedByBot,
  };
}

export function shouldCloseGlobalBotForMapsDrawer({
  globalBotOpen,
  isCompactConcurrentViewport,
}: {
  globalBotOpen: boolean;
  isCompactConcurrentViewport: boolean;
}): boolean {
  return globalBotOpen && isCompactConcurrentViewport;
}

export type MapsResultMode = 'entry' | 'review';

export interface MapsResultOption {
  value: MapsReviewInput['result'];
  label: string;
}

export const MAPS_ENTRY_RESULT_OPTIONS: readonly MapsResultOption[] = [
  {value: 'verified', label: '核对在营（可纳入潜客）'},
  {value: 'uncertain', label: '信息待确认（归入待核）'},
  {value: 'mismatch', label: '不匹配 / 停业 / 纯零售（归入排除）'},
];

export const MAPS_REVIEW_RESULT_OPTIONS: readonly MapsResultOption[] = [
  {value: 'verified', label: '核对一致（记录核验，不改分桶）'},
  {value: 'uncertain', label: '暂无法确认（记录备注，不改分桶）'},
  {value: 'mismatch', label: '信息不匹配（仅记核验备注，不改分桶）'},
];

export function getMapsResultOptions(mode: MapsResultMode): readonly MapsResultOption[] {
  return mode === 'review' ? MAPS_REVIEW_RESULT_OPTIONS : MAPS_ENTRY_RESULT_OPTIONS;
}

export function mapsDrawerPolicyText(mode: MapsResultMode): string {
  if (mode === 'review') {
    return '仅打开官方 Google Maps 公开链接供人工复核，提交后仅记录核验备注，不更改当前分桶与潜客状态；系统不自动抓取 Maps 或社媒页面。';
  }
  return '仅打开官方 Google Maps 公开链接供人工核对，提交后按核对结论新建条目并归入对应分桶；系统不自动抓取 Maps 或社媒页面。';
}

export function mapsReviewResultLabel(result: MapsReviewInput['result']): string {
  if (result === 'verified') return '一致';
  if (result === 'mismatch') return '不匹配（未改分桶）';
  return '待确认';
}

export function formatMapsReviewSummary(review: Pick<MapsReviewInput, 'result' | 'note'>): string {
  const prefix = `Maps 复核：${mapsReviewResultLabel(review.result)}`;
  const note = review.note.trim();
  return note ? `${prefix} · ${note}` : prefix;
}

export interface MapsEntryDraft {
  companyName: string;
  domain: string;
  email: string;
  country: string;
  url: string;
  result: MapsReviewInput['result'];
  note: string;
}

export function validateMapsEntryDraft(
  draft: MapsEntryDraft,
): {ok: true; entry: MapsEntry} | {ok: false; error: string} {
  const companyName = draft.companyName.trim();
  if (!companyName) return {ok: false, error: '请填写企业名称'};
  const reviewCheck = validateMapsReviewDraft(draft);
  if (!reviewCheck.ok) return reviewCheck;
  return {
    ok: true,
    entry: {
      companyName,
      domain: draft.domain.trim(),
      email: draft.email.trim(),
      country: draft.country.trim(),
      ...reviewCheck.review,
    },
  };
}

export function validateMapsReviewDraft(
  draft: Pick<MapsReviewInput, 'url' | 'result' | 'note'>,
): {ok: true; review: MapsReviewInput} | {ok: false; error: string} {
  const url = draft.url.trim();
  if (!officialMapsUrl(url)) {
    return {ok: false, error: '请使用官方 Google Maps 链接（https://www.google.com/maps/... 或 https://maps.google.com/?q=...）'};
  }
  const note = draft.note.trim();
  if (!note) return {ok: false, error: '请填写人工核对备注'};
  if (note.length > 800) return {ok: false, error: '备注请控制在 800 字以内'};
  return {
    ok: true,
    review: {url, result: draft.result, note},
  };
}

export function formatShortTimestamp(iso: string): string {
  if (!iso) return '';
  return iso.replace('T', ' ').slice(0, 16);
}

export function cleanSingleLineSnippet(text: string | null | undefined): string {
  if (!text) return '';
  return text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

export function formatReadableExcerpt(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
