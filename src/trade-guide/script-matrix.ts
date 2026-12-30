import {
  SALES_SOP_ROADMAP_STEPS,
  type TradeGuideArticleMeta,
} from './manifest.ts';
import {
  parseTradeGuideMarkdown,
  type MarkdownScriptBlock,
} from './markdown.ts';

export interface ScriptTextSegment {
  text: string;
  isSlot: boolean;
}

export type SalesScriptTone =
  | 'sky'
  | 'indigo'
  | 'orange'
  | 'rose'
  | 'violet'
  | 'emerald'
  | 'teal'
  | 'slate';

export type SalesScriptScope = 'current' | 'all';

export interface SalesScriptFilterChip {
  id: string;
  label: string;
  tone: SalesScriptTone;
  slugs: readonly string[];
  keywordRe: RegExp;
}

export interface SalesScriptEntry {
  uid: string;
  block: MarkdownScriptBlock;
  articleSlug: string;
  articleTitle: string;
  navIndex: string;
  stageLabel: string;
  tone: SalesScriptTone;
  matchedChips: readonly string[];
  searchableText: string;
}

export interface SalesScriptChipCount {
  id: string;
  label: string;
  tone: SalesScriptTone;
  count: number;
}

const SCRIPT_PLACEHOLDER_RE = /\{[^{}\n]+\}/g;

/**
 * Splits a script string into plain text and `{placeholder}` slot segments for safe
 * React node rendering (zero dangerouslySetInnerHTML). Joining all segment texts
 * reproduces the exact input string verbatim.
 */
export function splitScriptPlaceholders(text: string): ScriptTextSegment[] {
  if (!text) return [];
  const segments: ScriptTextSegment[] = [];
  let lastIndex = 0;
  SCRIPT_PLACEHOLDER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = SCRIPT_PLACEHOLDER_RE.exec(text)) !== null) {
    const start = match.index;
    const token = match[0];
    if (start > lastIndex) {
      segments.push({text: text.slice(lastIndex, start), isSlot: false});
    }
    segments.push({text: token, isSlot: true});
    lastIndex = start + token.length;
  }

  if (lastIndex < text.length) {
    segments.push({text: text.slice(lastIndex), isSlot: false});
  }
  return segments;
}

export const SALES_SCRIPT_FILTER_CHIPS: readonly SalesScriptFilterChip[] = [
  {
    id: 'icebreak',
    label: '破冰接客',
    tone: 'sky',
    slugs: ['step-1-research-icebreak', 'prospecting-opener-three-touches'],
    keywordRe: /破冰|首触达|开场|泛询盘|背调|interested|whatsapp|三段式/i,
  },
  {
    id: 'discovery',
    label: '需求与寄样',
    tone: 'indigo',
    slugs: ['step-2-give-first-discovery', 'step-3-verify-sample'],
    keywordRe: /需求|选型|moq|试单|寄样|样品|装柜|单重|尺寸|托盘|验厂|验真|pallet|40hq/i,
  },
  {
    id: 'quote',
    label: '价值报价',
    tone: 'orange',
    slugs: ['step-4-value-quote-terms'],
    keywordRe: /报价|底价|阶梯|价格|运费|三段账|cif|fob|exw|ddp|price\s*list|quote|freight/i,
  },
  {
    id: 'bargain',
    label: '砍价异议',
    tone: 'rose',
    slugs: ['step-5-bargain-objections'],
    keywordRe: /砍价|比价|异议|让价|太贵|降价|plan\s*b|too\s*expensive|cheaper|discount/i,
  },
  {
    id: 'revival',
    label: '沉默唤醒',
    tone: 'violet',
    slugs: ['step-6-ghosting-revival'],
    keywordRe: /已读不回|沉默|唤醒|跟进|止损|no\s*rush|heads-up|allocation/i,
  },
  {
    id: 'closing',
    label: '催单回款',
    tone: 'rose',
    slugs: ['step-7-closing-payment'],
    keywordRe: /催单|签单|回款|定金|尾款|账期|proforma|\bpi\b|\boa\b|deposit|payment/i,
  },
  {
    id: 'delivery',
    label: '交付复购',
    tone: 'emerald',
    slugs: ['step-8-delivery-complaints'],
    keywordRe: /交付|船期|延误|客诉|破损|撤单|复购|质保|出货|shipment|inspection|qc/i,
  },
  {
    id: 'special',
    label: '专项与冷电',
    tone: 'teal',
    slugs: ['tool-ammo-and-hooks', 'full-dialogue-demo', 'special-call-video-expo', 'prospecting-cold-calling'],
    keywordRe: /冷电|电话|前台|视频会|展会|探厂|弹药|钩子|cold\s*call|10-min\s*call/i,
  },
];

const ROADMAP_BY_SLUG = new Map(SALES_SOP_ROADMAP_STEPS.map(step => [step.slug, step]));

const STEP_TONE_BY_NUMBER: Readonly<Record<number, SalesScriptTone>> = {
  1: 'sky',
  2: 'sky',
  3: 'indigo',
  4: 'orange',
  5: 'rose',
  6: 'violet',
  7: 'rose',
  8: 'emerald',
};

const STEP_CHIP_BY_SLUG: Readonly<Record<string, string>> = {
  'step-1-research-icebreak': 'icebreak',
  'step-2-give-first-discovery': 'discovery',
  'step-3-verify-sample': 'discovery',
  'step-4-value-quote-terms': 'quote',
  'step-5-bargain-objections': 'bargain',
  'step-6-ghosting-revival': 'revival',
  'step-7-closing-payment': 'closing',
  'step-8-delivery-complaints': 'delivery',
};

export function getSalesStepTone(stepNumber: number): SalesScriptTone {
  return STEP_TONE_BY_NUMBER[stepNumber] ?? 'sky';
}

export function getSalesStepChipId(slug: string): string {
  return STEP_CHIP_BY_SLUG[slug] ?? 'all';
}

function resolveStageMeta(article: TradeGuideArticleMeta): {label: string; tone: SalesScriptTone} {
  const step = ROADMAP_BY_SLUG.get(article.slug);
  if (step) {
    return {
      label: `${step.code} ${step.name}`,
      tone: getSalesStepTone(step.step),
    };
  }
  if (article.slug === 'chat-sop-overview') {
    return {label: '心法总览', tone: 'sky'};
  }
  if (article.group === '实战专项') {
    return {label: '实战专项', tone: 'indigo'};
  }
  if (article.group === '主动开发') {
    return {label: '主动开发', tone: 'teal'};
  }
  return {label: article.group || '实战话术', tone: 'slate'};
}

function resolveMatchedChips(
  article: TradeGuideArticleMeta,
  block: MarkdownScriptBlock,
): string[] {
  const combined = `${block.label}\n${block.note}\n${block.text}`;
  const matched: string[] = [];
  for (const chip of SALES_SCRIPT_FILTER_CHIPS) {
    if (chip.slugs.includes(article.slug) || chip.keywordRe.test(combined)) {
      matched.push(chip.id);
    }
  }
  return matched;
}

export function buildSalesScriptCatalog(
  articles: readonly TradeGuideArticleMeta[],
  getRawMarkdown: (contentFile: string) => string,
): SalesScriptEntry[] {
  const entries: SalesScriptEntry[] = [];
  for (const article of articles) {
    const parsed = parseTradeGuideMarkdown(getRawMarkdown(article.contentFile));
    if (!parsed.scripts.length) continue;
    const stage = resolveStageMeta(article);
    const articleTitle = article.shortTitle ?? article.title;
    for (const block of parsed.scripts) {
      const matchedChips = resolveMatchedChips(article, block);
      const searchableText = [
        block.label,
        block.lang,
        block.note,
        block.text,
        article.title,
        articleTitle,
        stage.label,
        article.tags.join(' '),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      entries.push({
        uid: `${article.slug}::${block.id}`,
        block,
        articleSlug: article.slug,
        articleTitle,
        navIndex: article.navIndex ?? '',
        stageLabel: stage.label,
        tone: stage.tone,
        matchedChips,
        searchableText,
      });
    }
  }
  return entries;
}

export function buildDocScriptEntries(
  article: TradeGuideArticleMeta,
  scripts: readonly MarkdownScriptBlock[],
): SalesScriptEntry[] {
  const stage = resolveStageMeta(article);
  const articleTitle = article.shortTitle ?? article.title;
  return scripts.map(block => ({
    uid: `${article.slug}::${block.id}`,
    block,
    articleSlug: article.slug,
    articleTitle,
    navIndex: article.navIndex ?? '',
    stageLabel: stage.label,
    tone: stage.tone,
    matchedChips: resolveMatchedChips(article, block),
    searchableText: [
      block.label,
      block.lang,
      block.note,
      block.text,
      article.title,
      articleTitle,
      stage.label,
      article.tags.join(' '),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase(),
  }));
}

function selectByScope(
  catalog: readonly SalesScriptEntry[],
  scope: SalesScriptScope,
  activeSlug?: string,
): SalesScriptEntry[] {
  if (scope === 'all' || !activeSlug) return [...catalog];
  return catalog.filter(entry => entry.articleSlug === activeSlug);
}

export function getAvailableScriptChips(
  catalog: readonly SalesScriptEntry[],
  scope: SalesScriptScope,
  activeSlug?: string,
): SalesScriptChipCount[] {
  const scoped = selectByScope(catalog, scope, activeSlug);
  const chips: SalesScriptChipCount[] = [
    {id: 'all', label: '全部场景', tone: 'slate', count: scoped.length},
  ];
  for (const chip of SALES_SCRIPT_FILTER_CHIPS) {
    const count = scoped.filter(entry => entry.matchedChips.includes(chip.id)).length;
    if (count > 0) {
      chips.push({id: chip.id, label: chip.label, tone: chip.tone, count});
    }
  }
  return chips;
}

export function filterSalesScripts(
  catalog: readonly SalesScriptEntry[],
  options: {
    scope: SalesScriptScope;
    activeSlug?: string;
    chipId?: string;
    query?: string;
  },
): SalesScriptEntry[] {
  const {scope, activeSlug, chipId = 'all', query = ''} = options;
  let list = selectByScope(catalog, scope, activeSlug);
  if (chipId && chipId !== 'all') {
    list = list.filter(entry => entry.matchedChips.includes(chipId));
  }
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length > 0) {
    list = list.filter(entry => tokens.every(token => entry.searchableText.includes(token)));
  }
  return list;
}
