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
  /** Concise navigation label to prevent 1-character widow wraps in the 288px drawer. */
  shortTitle?: string;
  /** Drawer index badge (e.g. 00..15, A1..A4, B1..B2, C1). */
  navIndex?: string;
  /** Light subgroup label inside the directory drawer (used by the 16-doc sales section). */
  group?: string;
  summary: string;
  order: number;
  tags: readonly string[];
  updatedAt: string;
  readMinutes: number;
  source: TradeGuideArticleSource;
  /** Relative path under src/trade-guide/ for Vite ?raw binding and PAUL-14 drop-in replacement. */
  contentFile: string;
}

export interface TradeGuideArticleGroup {
  id: string;
  sectionId: TradeGuideSectionId;
  label: string;
  items: TradeGuideArticleMeta[];
}

export interface TradeGuideSopRoadmapStep {
  step: number;
  code: string;
  name: string;
  short: string;
  phase: 'trust' | 'objection' | 'close';
  nextCue: string;
  slug: string;
}

export const SALES_SOP_ROADMAP_STEPS: readonly TradeGuideSopRoadmapStep[] = [
  {
    step: 1,
    code: '01',
    name: '背调破冰',
    short: '3 分钟五维核验',
    phase: 'trust',
    nextCue: '→ 02',
    slug: 'step-1-research-icebreak',
  },
  {
    step: 2,
    code: '02',
    name: '需求掘金',
    short: '先给后问顾问选型',
    phase: 'trust',
    nextCue: '→ 03',
    slug: 'step-2-give-first-discovery',
  },
  {
    step: 3,
    code: '03',
    name: '核货寄样',
    short: '装柜算费与抵扣样',
    phase: 'trust',
    nextCue: '→ 04',
    slug: 'step-3-verify-sample',
  },
  {
    step: 4,
    code: '04',
    name: '价值报价',
    short: 'ABC 分级与三段账',
    phase: 'trust',
    nextCue: '→ 05',
    slug: 'step-4-value-quote-terms',
  },
  {
    step: 5,
    code: '05',
    name: '比价异议',
    short: '切三刀与条件让价',
    phase: 'objection',
    nextCue: '→ 06',
    slug: 'step-5-bargain-objections',
  },
  {
    step: 6,
    code: '06',
    name: '沉默唤醒',
    short: '3-5-7-15-30 节奏',
    phase: 'objection',
    nextCue: '→ 07',
    slug: 'step-6-ghosting-revival',
  },
  {
    step: 7,
    code: '07',
    name: '催单回款',
    short: 'PI 六核对与锁货权',
    phase: 'close',
    nextCue: '→ 08',
    slug: 'step-7-closing-payment',
  },
  {
    step: 8,
    code: '08',
    name: '交付复购',
    short: '预警控损与老客裂变',
    phase: 'close',
    nextCue: '↻ 复购',
    slug: 'step-8-delivery-complaints',
  },
];

export const TRADE_GUIDE_SECTIONS: readonly TradeGuideSectionMeta[] = [
  {
    id: 'intro',
    label: '外贸入门',
    description: '面向新人与转岗业务员：厘清主流贸易术语风险划分、基础收付款梯度与高频业务名词。',
    order: 1,
    roadmap: [],
  },
  {
    id: 'workflow',
    label: '外贸流程',
    description: '标准 B2B 出口全链路作业手册，讲清货、钱、单据三条并行主线与核心单证流转。',
    order: 2,
    roadmap: [],
  },
  {
    id: 'marketing',
    label: '外贸营销',
    description: '沉淀目标市场分析框架、买家画像与政策价格动态调研方法，支撑区域开拓决策。',
    order: 3,
    roadmap: [],
  },
  {
    id: 'sales',
    label: '外贸销售',
    description: '沉淀一线外贸聊单破冰、先给后问、阶梯报价、异议化解、沉默唤醒与主动开发全链路实操手册。',
    order: 4,
    roadmap: [],
  },
];

/**
 * Pure TS content manifest contract for TradeGuide.
 * All 23 Feishu-exported trade SOP documents across 4 exclusive sections.
 */
export const TRADE_GUIDE_ARTICLES: readonly TradeGuideArticleMeta[] = [
  // 1. intro (外贸入门 · 4 篇)
  {
    section: 'intro',
    slug: 'trade-basics-overview',
    title: '外贸常识总览',
    shortTitle: '外贸常识总览',
    navIndex: 'A1',
    summary: '梳理一单外贸从问价到收齐货款的物流、单据与收款核心入口，帮助新人快速查漏补缺。',
    order: 1,
    tags: ['外贸入门', '常识总览', '装箱单', '提单'],
    updatedAt: '2026-12-30',
    readMinutes: 2,
    source: 'feishu-sync',
    contentFile: 'content/intro/trade-basics-overview.md',
  },
  {
    section: 'intro',
    slug: 'incoterms-guide',
    title: '贸易术语 EXW / FOB / CIF / DDP',
    shortTitle: '贸易术语 EXW/FOB/CIF/DDP',
    navIndex: 'A2',
    summary: '图文对照 Incoterms 2020 四大高频贸易术语的费用与风险交接点，附成本分层算账与双清包税辨析。',
    order: 2,
    tags: ['Incoterms', 'EXW', 'FOB', 'CIF', 'DDP'],
    updatedAt: '2026-12-30',
    readMinutes: 6,
    source: 'feishu-sync',
    contentFile: 'content/intro/incoterms-guide.md',
  },
  {
    section: 'intro',
    slug: 'payment-and-risk',
    title: '收款和风险',
    shortTitle: '收款与货权风控',
    navIndex: 'A3',
    summary: '讲清 T/T 定金与尾款节奏、开船后控提单货权逻辑、电放原理以及常见收款异议应答。',
    order: 3,
    tags: ['收款', 'T/T', '提单', '电放', '风控'],
    updatedAt: '2026-12-30',
    readMinutes: 3,
    source: 'feishu-sync',
    contentFile: 'content/intro/payment-and-risk.md',
  },
  {
    section: 'intro',
    slug: 'trade-glossary',
    title: '名词解释',
    shortTitle: '外贸高频名词速查',
    navIndex: 'A4',
    summary: '按一线跟单与聊单场景速查外贸高频缩写与行业术语：MOQ、PI/CI/PL、B/L、LCL/FCL、CBM 与 HS 编码。',
    order: 4,
    tags: ['名词解释', '术语速查', 'MOQ', 'CBM', 'HS编码'],
    updatedAt: '2026-12-30',
    readMinutes: 5,
    source: 'feishu-sync',
    contentFile: 'content/intro/trade-glossary.md',
  },

  // 2. workflow (外贸流程 · 2 篇)
  {
    section: 'workflow',
    slug: 'deal-lifecycle',
    title: '一单生意的全貌',
    shortTitle: '一单生意的全貌（货/钱/单）',
    navIndex: 'B1',
    summary: '双流程图拆解外贸出口五道坎、工厂到目的港物流链路，以及货、钱、单据三条并行主线节奏。',
    order: 1,
    tags: ['外贸流程', '全链路', '货代', '海运', '尾款'],
    updatedAt: '2026-12-30',
    readMinutes: 5,
    source: 'feishu-sync',
    contentFile: 'content/workflow/deal-lifecycle.md',
  },
  {
    section: 'workflow',
    slug: 'trade-documents-guide',
    title: '单据：报价单、PI、CI、装箱单、提单',
    shortTitle: '单据：报价 / PI / CI / 装箱 / 提单',
    navIndex: 'B2',
    summary: '一图厘清报价单、形式发票 PI、合同、商业发票 CI、装箱单 PL 与提单 B/L 的职责、时机与订舱要素。',
    order: 2,
    tags: ['单据', 'PI', 'CI', '装箱单', '提单', '订舱'],
    updatedAt: '2026-12-30',
    readMinutes: 4,
    source: 'feishu-sync',
    contentFile: 'content/workflow/trade-documents-guide.md',
  },

  // 3. marketing (外贸营销 · 1 篇)
  {
    section: 'marketing',
    slug: 'market-analysis-and-research',
    title: '市场分析与调研',
    shortTitle: '目标市场分析与调研框架',
    navIndex: 'C1',
    summary: '结构化目标市场调研框架：涵盖市场格局、买家角色、人文沟通、准入清关以及政策价格动态追踪。',
    order: 1,
    tags: ['市场分析', '市场调研', '准入清关', '政策动态'],
    updatedAt: '2026-12-30',
    readMinutes: 3,
    source: 'feishu-sync',
    contentFile: 'content/marketing/market-analysis-and-research.md',
  },

  // 4. sales (外贸销售 · 16 篇，chat-sop-overview 为默认首篇)
  {
    section: 'sales',
    slug: 'chat-sop-overview',
    title: '客户聊天 SOP',
    shortTitle: '客户聊天 SOP · 八步全景闭环',
    navIndex: '00',
    group: '八步 SOP',
    summary: '外贸 B2B 全链路客户沟通总控中台：八步全景闭环、先给后问八条心法、六大信息弹药与全球区域调性速查。',
    order: 1,
    tags: ['聊天SOP', '先给后问', '信息弹药', 'WhatsApp', '中台路由'],
    updatedAt: '2026-12-30',
    readMinutes: 16,
    source: 'feishu-sync',
    contentFile: 'content/sales/chat-sop-overview.md',
  },
  {
    section: 'sales',
    slug: 'step-1-research-icebreak',
    title: '第 1 步 背调定调与破冰接客',
    shortTitle: '第 1 步 背调定调与破冰接客',
    navIndex: '01',
    group: '八步 SOP',
    summary: '开口前 3 分钟五维背调防骗，破解只回 Hi / Interested、欧洲单条首触达、转 WhatsApp 与身份核验。',
    order: 2,
    tags: ['背调', '破冰', 'WhatsApp', 'Price List', '冷开发'],
    updatedAt: '2026-12-30',
    readMinutes: 18,
    source: 'feishu-sync',
    contentFile: 'content/sales/step-1-research-icebreak.md',
  },
  {
    section: 'sales',
    slug: 'step-2-give-first-discovery',
    title: '第 2 步 先给后问·需求挖掘与选型',
    shortTitle: '第 2 步 先给后问·需求选型',
    navIndex: '02',
    group: '八步 SOP',
    summary: '化解一问需求就沉默、模糊图问价、刁钻参数与 MOQ 异议，用先给后问顾问式选型推进试单。',
    order: 3,
    tags: ['需求挖掘', '先给后问', 'MOQ', '选型', '小试单'],
    updatedAt: '2026-12-30',
    readMinutes: 22,
    source: 'feishu-sync',
    contentFile: 'content/sales/step-2-give-first-discovery.md',
  },
  {
    section: 'sales',
    slug: 'step-3-verify-sample',
    title: '第 3 步 核货验真与付费寄样',
    shortTitle: '第 3 步 核货验真与付费寄样',
    navIndex: '03',
    group: '八步 SOP',
    summary: '一步给全装柜算费数据、优雅拒免费样与抵扣机制、合规核验授权凭证与寄样闭环促大货。',
    order: 4,
    tags: ['核货', '付费寄样', '装柜数据', '验真', '视频验厂'],
    updatedAt: '2026-12-30',
    readMinutes: 24,
    source: 'feishu-sync',
    contentFile: 'content/sales/step-3-verify-sample.md',
  },
  {
    section: 'sales',
    slug: 'step-4-value-quote-terms',
    title: '第 4 步 价值前置报价与贸易条款',
    shortTitle: '第 4 步 价值报价与贸易条款',
    navIndex: '04',
    group: '八步 SOP',
    summary: '掌握 ABC 分级报价、区间换条件、价值前置报价表结构与 EXW/FOB/CIF/DDP 三段账拆解。',
    order: 5,
    tags: ['报价', '价值前置', '阶梯价', '贸易条款', 'FOB'],
    updatedAt: '2026-12-30',
    readMinutes: 18,
    source: 'feishu-sync',
    contentFile: 'content/sales/step-4-value-quote-terms.md',
  },
  {
    section: 'sales',
    slug: 'step-5-bargain-objections',
    title: '第 5 步 比价、砍价与商务异议',
    shortTitle: '第 5 步 比价、砍价与异议',
    navIndex: '05',
    group: '八步 SOP',
    summary: '切三刀拆解总账、抓竞品低价缺项、有条件让价与 Plan B、破解大单画饼压首单及独家代理谈判。',
    order: 6,
    tags: ['砍价', '比价', '异议处理', 'Plan B', '条件交换'],
    updatedAt: '2026-12-30',
    readMinutes: 25,
    source: 'feishu-sync',
    contentFile: 'content/sales/step-5-bargain-objections.md',
  },
  {
    section: 'sales',
    slug: 'step-6-ghosting-revival',
    title: '第 6 步 已读不回与沉默唤醒',
    shortTitle: '第 6 步 已读不回与沉默唤醒',
    navIndex: '06',
    group: '八步 SOP',
    summary: '失联五维诊断、3-5-7-15-30 唤醒节奏、一页汇报单、社媒养单与优雅止损激活话术全集。',
    order: 7,
    tags: ['已读不回', '沉默唤醒', '跟进节奏', 'WhatsApp', '止损'],
    updatedAt: '2026-12-30',
    readMinutes: 21,
    source: 'feishu-sync',
    contentFile: 'content/sales/step-6-ghosting-revival.md',
  },
  {
    section: 'sales',
    slug: 'step-7-closing-payment',
    title: '第 7 步 临门催单、签单与回款',
    shortTitle: '第 7 步 临门催单、签单回款',
    navIndex: '07',
    group: '八步 SOP',
    summary: '温和催单四笔账、发 PI 催定金、安全感化解 OA 账期诉求、尾款货权防线与 PI 六项防扯皮核对表。',
    order: 8,
    tags: ['催单', '签单', 'PI', 'OA账期', '回款'],
    updatedAt: '2026-12-30',
    readMinutes: 24,
    source: 'feishu-sync',
    contentFile: 'content/sales/step-7-closing-payment.md',
  },
  {
    section: 'sales',
    slug: 'step-8-delivery-complaints',
    title: '第 8 步 交付异常、客诉与长线关系',
    shortTitle: '第 8 步 交付异常、客诉复购',
    navIndex: '08',
    group: '八步 SOP',
    summary: '船期延误事前预警、临发货撤单反转、到货破损单步取证与折让、高情商 Small Talk 及老客复购裂变。',
    order: 9,
    tags: ['交付异常', '客诉', '撤单反转', 'Small Talk', '复购'],
    updatedAt: '2026-12-30',
    readMinutes: 23,
    source: 'feishu-sync',
    contentFile: 'content/sales/step-8-delivery-complaints.md',
  },
  {
    section: 'sales',
    slug: 'tool-ammo-and-hooks',
    title: '工具：六大信息弹药库与破冰钩子',
    shortTitle: '六大信息弹药库与破冰钩子',
    navIndex: '09',
    group: '实战专项',
    summary: '即查即用的六大信息弹药英文骨架、12 个高转化破冰唤醒钩子与发前 10 秒毒药禁词替换表。',
    order: 10,
    tags: ['信息弹药', '破冰钩子', '禁词替换', '英文骨架'],
    updatedAt: '2026-12-30',
    readMinutes: 24,
    source: 'feishu-sync',
    contentFile: 'content/sales/tool-ammo-and-hooks.md',
  },
  {
    section: 'sales',
    slug: 'full-dialogue-demo',
    title: '完整对话示范（先给后问实战）',
    shortTitle: '完整对话示范（先给后问）',
    navIndex: '10',
    group: '实战专项',
    summary: '四组端到端五轮中英实战演练，逐轮拆解先给信息弹药、心法调用与拐点变招，覆盖首单到客诉复购。',
    order: 11,
    tags: ['对话示范', '实战演练', '先给后问', '中英对照'],
    updatedAt: '2026-12-30',
    readMinutes: 28,
    source: 'feishu-sync',
    contentFile: 'content/sales/full-dialogue-demo.md',
  },
  {
    section: 'sales',
    slug: 'special-call-video-expo',
    title: '专项：电话、视频会、展会与探厂',
    shortTitle: '电话、视频会、展会与探厂',
    navIndex: '11',
    group: '实战专项',
    summary: '陌生冷电 30 秒破冰、巧过前台、听 8 说 2 视频会控场、展会 5 问快筛与非工厂三段式验厂实战。',
    order: 12,
    tags: ['冷电', '视频会', '展会', '探厂', '验厂'],
    updatedAt: '2026-12-30',
    readMinutes: 21,
    source: 'feishu-sync',
    contentFile: 'content/sales/special-call-video-expo.md',
  },
  {
    section: 'sales',
    slug: 'prospecting-overview',
    title: '主动开发客户总览',
    shortTitle: '主动开发客户总览',
    navIndex: '12',
    group: '主动开发',
    summary: '厘清主动开发与广告询盘双腿并行打法，一图掌握找客户、背调分档、三次触达与电话推进七步法。',
    order: 13,
    tags: ['主动开发', '七步法', '背调分档', '三次触达'],
    updatedAt: '2026-12-30',
    readMinutes: 4,
    source: 'feishu-sync',
    contentFile: 'content/sales/prospecting-overview.md',
  },
  {
    section: 'sales',
    slug: 'prospecting-find-and-research',
    title: '找客户和背调',
    shortTitle: '找客户与三档背调',
    navIndex: '13',
    group: '主动开发',
    summary: '九大找客渠道实操、海关数据辐射法、A/B/C 三档背调打分标准与穿透老板/采购负责人方法。',
    order: 14,
    tags: ['找客户', '谷歌地图', '海关数据', 'LinkedIn', '背调'],
    updatedAt: '2026-12-30',
    readMinutes: 7,
    source: 'feishu-sync',
    contentFile: 'content/sales/prospecting-find-and-research.md',
  },
  {
    section: 'sales',
    slug: 'prospecting-opener-three-touches',
    title: '开场和三次触达',
    shortTitle: '开场消息与三次触达',
    navIndex: '14',
    group: '主动开发',
    summary: '社媒主页基建、三句话第一条消息结构、对比表破冰模板与周一/周四/下周一三次触达节奏。',
    order: 15,
    tags: ['主动开发', '第一条消息', '三次触达', '对比表'],
    updatedAt: '2026-12-30',
    readMinutes: 7,
    source: 'feishu-sync',
    contentFile: 'content/sales/prospecting-opener-three-touches.md',
  },
  {
    section: 'sales',
    slug: 'prospecting-cold-calling',
    title: '打电话',
    shortTitle: '打电话（陌生开发四关）',
    navIndex: '15',
    group: '主动开发',
    summary: '陌生开发电话四关推进：过前台拿名字、15 秒前三句开场、引导痛点深聊与收尾约下一步。',
    order: 16,
    tags: ['打电话', '陌生开发', 'Cold Call', '过前台'],
    updatedAt: '2026-12-30',
    readMinutes: 8,
    source: 'feishu-sync',
    contentFile: 'content/sales/prospecting-cold-calling.md',
  },
];

export const DEFAULT_TRADE_GUIDE_SECTION: TradeGuideSectionId = 'sales';
export const TRADE_GUIDE_LAST_ARTICLE_KEY = 'trade-kit-trade-guide-last-v1';

export interface TradeGuideArticleRef {
  section: TradeGuideSectionId;
  slug: string;
}

const SECTION_ID_SET = new Set<string>(TRADE_GUIDE_SECTIONS.map(section => section.id));

export function readLastTradeGuideArticle(
  storage?: Pick<Storage, 'getItem'> | null,
): TradeGuideArticleRef | null {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const raw = target?.getItem(TRADE_GUIDE_LAST_ARTICLE_KEY)?.trim();
    if (!raw) return null;
    const slash = raw.indexOf('/');
    if (slash <= 0 || slash >= raw.length - 1) return null;
    const section = normalizeTradeGuideSectionParam(raw.slice(0, slash));
    const slug = raw.slice(slash + 1).trim().toLowerCase();
    if (!section || !slug) return null;
    const matched = getArticlesBySection(section).find(article => article.slug.toLowerCase() === slug);
    return matched ? {section, slug: matched.slug} : null;
  } catch {
    return null;
  }
}

export function saveLastTradeGuideArticle(
  section: TradeGuideSectionId,
  slug: string,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem(TRADE_GUIDE_LAST_ARTICLE_KEY, `${section}/${slug}`);
  } catch {
    /* localStorage may be unavailable */
  }
}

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

export function getGroupedTradeGuideArticles(sectionId: TradeGuideSectionId | string): TradeGuideArticleGroup[] {
  const normalized = resolveTradeGuideSection(sectionId);
  const section = getTradeGuideSection(normalized);
  const items = getArticlesBySection(normalized);
  if (!items.length) return [];

  const hasSubgroups = items.some(article => Boolean(article.group));
  if (!hasSubgroups) {
    return [
      {
        id: `${normalized}-all`,
        sectionId: normalized,
        label: section.label,
        items,
      },
    ];
  }

  const groups = new Map<string, TradeGuideArticleGroup>();
  for (const article of items) {
    const label = article.group ?? section.label;
    const key = `${normalized}:${label}`;
    let group = groups.get(key);
    if (!group) {
      group = {id: key, sectionId: normalized, label, items: []};
      groups.set(key, group);
    }
    group.items.push(article);
  }
  return [...groups.values()];
}

export function getAdjacentTradeGuideArticles(
  sectionId: TradeGuideSectionId | string,
  slug: string | null | undefined,
): {prev: TradeGuideArticleMeta | null; next: TradeGuideArticleMeta | null} {
  const list = getArticlesBySection(sectionId);
  if (!list.length || !slug) return {prev: null, next: null};
  const idx = list.findIndex(item => item.slug === slug);
  if (idx < 0) return {prev: null, next: null};
  return {
    prev: idx > 0 ? list[idx - 1] : null,
    next: idx < list.length - 1 ? list[idx + 1] : null,
  };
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
  lastVisited?: TradeGuideArticleRef | null,
): {
  sectionId: TradeGuideSectionId;
  section: TradeGuideSectionMeta;
  articles: TradeGuideArticleMeta[];
  article: TradeGuideArticleMeta | null;
  canonicalPath: string;
  needsRedirect: boolean;
} {
  const parsedSection = normalizeTradeGuideSectionParam(sectionParam);
  const useRemembered = !sectionParam && !slugParam && lastVisited != null;
  const sectionId: TradeGuideSectionId = useRemembered
    ? resolveTradeGuideSection(lastVisited.section)
    : (parsedSection ?? DEFAULT_TRADE_GUIDE_SECTION);
  const section = getTradeGuideSection(sectionId);
  const articles = getArticlesBySection(sectionId);
  const article = resolveTradeGuideArticle(sectionId, useRemembered ? lastVisited.slug : slugParam);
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
