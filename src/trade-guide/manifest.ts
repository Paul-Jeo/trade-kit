export type TradeGuideSectionId = 'intro' | 'workflow' | 'marketing' | 'sales';

export type TradeGuideArticleSource = 'starter-demo' | 'feishu-sync' | 'editorial';

export interface TradeGuideRoadmapItem {
  title: string;
  tag: string;
}

export interface TradeGuideSectionMeta {
  id: TradeGuideSectionId;
  label: string;
  description: string;
  order: number;
  roadmap: readonly TradeGuideRoadmapItem[];
}

export interface TradeGuideArticleMeta {
  section: TradeGuideSectionId;
  slug: string;
  title: string;
  summary: string;
  order: number;
  tags: readonly string[];
  updatedAt: string;
  readMinutes: number;
  source: TradeGuideArticleSource;
  /** Relative path under src/trade-guide/ for Vite ?raw binding and PAUL-14 drop-in replacement. */
  contentFile: string;
}

export const TRADE_GUIDE_SECTIONS: readonly TradeGuideSectionMeta[] = [
  {
    id: 'intro',
    label: '外贸入门',
    description: '面向新人与转岗业务员：厘清主流贸易术语风险划分、基础收付款梯度与报价必备常识。',
    order: 1,
    roadmap: [
      {title: 'FOB / CIF / DDP 核心贸易术语对照与报价避坑', tag: '整理中'},
      {title: '常见外贸收付款方式风险梯度（T/T、L/C、OA）', tag: '整理中'},
      {title: '外贸单证全家桶速识（PI / CI / PL / B/L）', tag: '待排期'},
    ],
  },
  {
    id: 'workflow',
    label: '外贸流程',
    description: '标准 B2B 出口全链路作业手册，确保每一笔订单从询盘到收汇单证零错漏。',
    order: 2,
    roadmap: [
      {title: '外贸全链路标准 SOP：询盘 → 报价 → PI → 出运 → 报关收汇', tag: '整理中'},
      {title: '出运前验货清单与装箱监装拍照规范', tag: '待排期'},
      {title: '提单核对与目的港清关防改单检查表', tag: '待排期'},
    ],
  },
  {
    id: 'marketing',
    label: '外贸营销',
    description: '覆盖海外社媒推文日历、Meta / Google 获客广告结构与工厂/产品短视频脚本模板。',
    order: 3,
    roadmap: [
      {title: 'Facebook / LinkedIn 工业品每周 3 篇高转化推文模板', tag: '整理中'},
      {title: 'Meta Lead Form 外贸线索广告素材与防垃圾询盘配置', tag: '待排期'},
      {title: '60 秒工厂实拍与产线信任感短视频分镜脚本', tag: '待排期'},
    ],
  },
  {
    id: 'sales',
    label: '外贸销售',
    description: '沉淀一线外贸聊单破冰、需求分层、阶梯报价、异议化解与沉默唤醒实操方法。',
    order: 4,
    roadmap: [],
  },
];

/**
 * Pure TS content manifest contract shared with PAUL-14.
 * Replacing starter-demo sales docs with Feishu-exported markdown only requires
 * dropping the `.md` files into `src/trade-guide/content/sales/` and updating
 * this manifest + `content-bundle.ts`.
 */
export const TRADE_GUIDE_ARTICLES: readonly TradeGuideArticleMeta[] = [
  {
    section: 'sales',
    slug: 'facebook-chat-playbook',
    title: 'Facebook 外贸聊天用户培训知识库（首发示范实操手册）',
    summary: '覆盖 3 分钟黄金破冰、需求分层矩阵、五步转化漏斗、MOQ 与低价异议话术以及沉默唤醒防封红线。',
    order: 1,
    tags: ['Facebook', '破冰话术', 'MOQ', '异议处理', 'WhatsApp'],
    updatedAt: '2026-12-30',
    readMinutes: 12,
    source: 'starter-demo',
    contentFile: 'content/sales/facebook-chat-playbook.md',
  },
];

export const DEFAULT_TRADE_GUIDE_SECTION: TradeGuideSectionId = 'sales';

const SECTION_ID_SET = new Set<string>(TRADE_GUIDE_SECTIONS.map(section => section.id));

export function isTradeGuideSectionId(raw: string | null | undefined): raw is TradeGuideSectionId {
  if (!raw) return false;
  return SECTION_ID_SET.has(raw.trim().toLowerCase());
}

export function normalizeTradeGuideSectionParam(raw: string | null | undefined): TradeGuideSectionId | null {
  const normalized = raw?.trim().toLowerCase() ?? '';
  if (!SECTION_ID_SET.has(normalized)) return null;
  return normalized as TradeGuideSectionId;
}

export function resolveTradeGuideSection(raw: string | null | undefined): TradeGuideSectionId {
  return normalizeTradeGuideSectionParam(raw) ?? DEFAULT_TRADE_GUIDE_SECTION;
}

export function getTradeGuideSection(id: TradeGuideSectionId | string): TradeGuideSectionMeta {
  const normalized = resolveTradeGuideSection(id);
  return TRADE_GUIDE_SECTIONS.find(section => section.id === normalized) ?? TRADE_GUIDE_SECTIONS[0];
}

export function getArticlesBySection(id: TradeGuideSectionId | string): TradeGuideArticleMeta[] {
  const normalized = resolveTradeGuideSection(id);
  return TRADE_GUIDE_ARTICLES
    .filter(article => article.section === normalized)
    .sort((a, b) => a.order - b.order || a.slug.localeCompare(b.slug));
}

export function tradeGuideSectionHasArticles(id: TradeGuideSectionId): boolean {
  return TRADE_GUIDE_ARTICLES.some(article => article.section === id);
}

export function resolveTradeGuideArticle(
  section: TradeGuideSectionId | string,
  slug?: string | null,
): TradeGuideArticleMeta | null {
  const list = getArticlesBySection(section);
  if (!list.length) return null;
  const normalizedSlug = slug?.trim().toLowerCase();
  if (normalizedSlug) {
    const matched = list.find(article => article.slug.toLowerCase() === normalizedSlug);
    if (matched) return matched;
  }
  return list[0];
}

export function resolveTradeGuideRoute(
  sectionParam?: string | null,
  slugParam?: string | null,
): {
  sectionId: TradeGuideSectionId;
  section: TradeGuideSectionMeta;
  articles: TradeGuideArticleMeta[];
  article: TradeGuideArticleMeta | null;
  canonicalPath: string;
  needsRedirect: boolean;
} {
  const parsedSection = normalizeTradeGuideSectionParam(sectionParam);
  const sectionId: TradeGuideSectionId = parsedSection ?? DEFAULT_TRADE_GUIDE_SECTION;
  const section = getTradeGuideSection(sectionId);
  const articles = getArticlesBySection(sectionId);
  const article = resolveTradeGuideArticle(sectionId, slugParam);
  const canonicalPath = tradeGuidePath(sectionId, article?.slug);
  const needsRedirect =
    !parsedSection ||
    sectionParam !== sectionId ||
    Boolean(slugParam && (!article || slugParam !== article.slug));
  return {sectionId, section, articles, article, canonicalPath, needsRedirect};
}

/**
 * Pure relative asset resolver anchored to an article's `contentFile` directory.
 * Prevents path traversal outside `content/` and returns only URLs present in `assetMap`.
 */
export function resolveTradeGuideAssetUrlFromMap(
  sanitizedSrc: string,
  contentFile: string,
  assetMap: Readonly<Record<string, string>>,
): string | null {
  const src = sanitizedSrc.trim();
  if (!src) return null;
  if (/^https:\/\//i.test(src)) return src;
  if (src.includes('\\') || src.includes(':') || src.startsWith('/')) return null;

  const cleanDoc = contentFile.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const docSegments = cleanDoc.split('/').filter(Boolean);
  if (docSegments.length < 2 || docSegments[0] !== 'content') return null;

  const stack = docSegments.slice(0, -1);
  for (const part of src.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length <= 1) return null;
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  if (stack.length < 2 || stack[0] !== 'content') return null;

  const relKey = stack.join('/');
  const dotKey = `./${relKey}`;
  if (Object.hasOwn(assetMap, dotKey)) return assetMap[dotKey];
  if (Object.hasOwn(assetMap, relKey)) return assetMap[relKey];
  return null;
}

export function tradeGuidePath(section: TradeGuideSectionId, slug?: string | null): string {
  const cleanSlug = slug?.trim();
  return cleanSlug ? `/trade-guide/${section}/${encodeURIComponent(cleanSlug)}` : `/trade-guide/${section}`;
}

export function tradeGuideSourceLabel(source: TradeGuideArticleSource): string {
  if (source === 'starter-demo') return '首发示范版';
  if (source === 'feishu-sync') return '官方原稿';
  return '编辑部修订';
}

export function validateTradeGuideManifest(
  sections: readonly TradeGuideSectionMeta[] = TRADE_GUIDE_SECTIONS,
  articles: readonly TradeGuideArticleMeta[] = TRADE_GUIDE_ARTICLES,
): string[] {
  const errors: string[] = [];
  const sectionIds = new Set<string>();
  for (const sec of sections) {
    if (sectionIds.has(sec.id)) errors.push(`Duplicate section id: ${sec.id}`);
    sectionIds.add(sec.id);
    if (!sec.label.trim()) errors.push(`Empty section label: ${sec.id}`);
  }
  const seenKeys = new Set<string>();
  for (const art of articles) {
    if (!sectionIds.has(art.section)) errors.push(`Unknown section "${art.section}" for article "${art.slug}"`);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(art.slug)) errors.push(`Invalid slug format: ${art.slug}`);
    const key = `${art.section}/${art.slug}`;
    if (seenKeys.has(key)) errors.push(`Duplicate article key: ${key}`);
    seenKeys.add(key);
    if (!art.title.trim()) errors.push(`Empty title for ${key}`);
    if (!art.summary.trim()) errors.push(`Empty summary for ${key}`);
    if (!art.contentFile.trim() || !art.contentFile.endsWith('.md')) errors.push(`Invalid contentFile for ${key}`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(art.updatedAt)) errors.push(`Invalid updatedAt date for ${key}`);
    if (!Number.isFinite(art.readMinutes) || art.readMinutes <= 0) errors.push(`Invalid readMinutes for ${key}`);
  }
  return errors;
}
