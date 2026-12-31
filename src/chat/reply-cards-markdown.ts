import type {
  ChatCustomerDetail,
  ChatMessage,
  ChatThread,
} from '../chat-types.ts';
import {chatLanguageLabel, threadDisplayTitle, type ChatForeignLanguage} from './chat-utils.ts';

export const VELA_REPLY_CARDS_FENCE = 'vela-reply-cards';

export const ONE_CLICK_DRAFT_DISPLAY_PROMPT = '帮我结合最近聊天起草双语回复方案';
export const ONE_CLICK_DRAFT_MODEL_PROMPT =
  '请结合最近聊天与客户资料，给出 2 套可直接发送的双语回复方案，并用 vela-reply-cards 代码块输出。';

export interface ParsedReplyCardLine {
  foreignText: string;
  chineseMeaning: string;
}

export interface ParsedReplyCardOption {
  strategy: string;
  foreignText: string;
  chineseMeaning: string;
  lines: ParsedReplyCardLine[];
}

export interface ParsedReplyCardsBlock {
  diagnosis?: string;
  unverifiedItems: string[];
  options: ParsedReplyCardOption[];
}

export type ReplyCardsMarkdownSegment =
  | {kind: 'markdown'; content: string}
  | {kind: 'reply-cards'; blockIndex: number; data: ParsedReplyCardsBlock}
  | {kind: 'reply-cards-loading'; blockIndex: number}
  | {kind: 'reply-cards-fallback'; blockIndex: number; raw: string; fallbackText: string};

export interface ParsedUserRevisionPrompt {
  sourceTime: string;
  displayNumber: number;
  foreignText: string;
  request: string;
}

const MAX_RECENT_MESSAGES_IN_CONTEXT = 8;
const MAX_SINGLE_MESSAGE_CHARS = 160;
const MAX_TOTAL_MESSAGES_CHARS = 1100;

function trimString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeLine(raw: unknown): ParsedReplyCardLine | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const foreignText =
    trimString(obj.foreignText) ||
    trimString(obj.foreign) ||
    trimString(obj.text);
  const chineseMeaning =
    trimString(obj.chineseMeaning) ||
    trimString(obj.chinese) ||
    trimString(obj.zh);
  if (!foreignText && !chineseMeaning) return null;
  return {foreignText, chineseMeaning};
}

function normalizeOption(raw: unknown, index: number, total: number): ParsedReplyCardOption | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const rawLines = Array.isArray(obj.lines) ? obj.lines : null;
  const lines: ParsedReplyCardLine[] = [];
  if (rawLines) {
    for (const item of rawLines) {
      const normalized = normalizeLine(item);
      if (normalized) lines.push(normalized);
    }
  }
  const topForeign =
    trimString(obj.foreignText) ||
    trimString(obj.foreign) ||
    trimString(obj.text);
  const topZh =
    trimString(obj.chineseMeaning) ||
    trimString(obj.chinese) ||
    trimString(obj.zh);

  if (lines.length === 0 && (topForeign || topZh)) {
    lines.push({foreignText: topForeign, chineseMeaning: topZh});
  }
  if (lines.length === 0) return null;

  const strategy =
    trimString(obj.strategy) ||
    trimString(obj.title) ||
    (total > 1 ? `方案 ${index + 1}` : '推荐回复');
  const foreignText =
    topForeign ||
    lines
      .map(line => line.foreignText)
      .filter(Boolean)
      .join('\n');
  const chineseMeaning =
    topZh ||
    lines
      .map(line => line.chineseMeaning)
      .filter(Boolean)
      .join('\n');

  return {
    strategy,
    foreignText,
    chineseMeaning,
    lines,
  };
}

function tryParseJson(raw: string): unknown {
  const cleaned = raw.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    // Tolerate trailing commas before } or ].
    const noTrailingComma = cleaned.replace(/,\s*([}\]])/g, '$1');
    try {
      return JSON.parse(noTrailingComma);
    } catch {
      return null;
    }
  }
}

function normalizeParsedPayload(rawJson: string): ParsedReplyCardsBlock | null {
  const parsed = tryParseJson(rawJson);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const obj = parsed as Record<string, unknown>;

  const rawList = Array.isArray(obj.options)
    ? obj.options
    : Array.isArray(obj.suggestions)
      ? obj.suggestions
      : null;

  const options: ParsedReplyCardOption[] = [];
  if (rawList) {
    for (let i = 0; i < rawList.length; i += 1) {
      const normalized = normalizeOption(rawList[i], i, rawList.length);
      if (normalized) options.push(normalized);
    }
  } else {
    // Single option object returned directly at root.
    const single = normalizeOption(obj, 0, 1);
    if (single) options.push(single);
  }

  if (options.length === 0) return null;

  const diagnosis = trimString(obj.diagnosis) || undefined;
  const unverifiedItems: string[] = [];
  if (Array.isArray(obj.unverifiedItems)) {
    for (const item of obj.unverifiedItems) {
      const clean = trimString(item);
      if (clean) unverifiedItems.push(clean);
    }
  }

  return {
    ...(diagnosis ? {diagnosis} : {}),
    unverifiedItems,
    options,
  };
}

function buildFallbackReadableText(raw: string): string {
  const extracted: string[] = [];
  const lineRe = /"(?:foreignText|chineseMeaning|diagnosis)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
  for (const match of raw.matchAll(lineRe)) {
    try {
      const decoded = JSON.parse(`"${match[1]}"`) as string;
      const clean = decoded.trim();
      if (clean) extracted.push(clean);
    } catch {
      const clean = match[1].trim();
      if (clean) extracted.push(clean);
    }
  }
  if (extracted.length > 0) return extracted.join('\n');
  return raw.trim();
}

function isReplyCardsOpenLine(trimmed: string): {ticks: number} | null {
  const match = trimmed.match(/^(`{3,})\s*vela-reply-cards\s*$/i);
  if (!match) return null;
  return {ticks: match[1].length};
}

function isPartialStreamingReplyCardsFence(trimmed: string): boolean {
  const match = trimmed.match(/^`{3,}\s*([a-zA-Z0-9-]*)$/);
  if (!match) return false;
  const tag = match[1].toLowerCase();
  return tag.length > 0 && VELA_REPLY_CARDS_FENCE.startsWith(tag) && tag !== VELA_REPLY_CARDS_FENCE;
}

function isClosingFence(trimmed: string, fenceChar: string, minLen: number): boolean {
  if (!trimmed.startsWith(fenceChar.repeat(minLen))) return false;
  const rest = trimmed.slice(minLen);
  return new RegExp(`^${fenceChar === '`' ? '`' : '~'}*\\s*$`).test(rest);
}

/**
 * Splits assistant Markdown into interleaved prose segments and structured
 * `vela-reply-cards` blocks. While `streaming` is true, any unclosed
 * `vela-reply-cards` block (or partial opening fence at EOF) emits a
 * `reply-cards-loading` segment so raw JSON never flashes in the UI.
 */
export function parseReplyCardsMarkdown(
  content: string,
  options: {streaming?: boolean} = {},
): ReplyCardsMarkdownSegment[] {
  const streaming = Boolean(options.streaming);
  const normalized = content.replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return [];

  const lines = normalized.split('\n');
  const segments: ReplyCardsMarkdownSegment[] = [];
  let mdBuffer: string[] = [];
  let blockIndex = 0;
  let otherFence: {char: '`' | '~'; len: number} | null = null;

  const flushMarkdown = () => {
    const joined = mdBuffer.join('\n');
    mdBuffer = [];
    if (joined.trim()) {
      segments.push({kind: 'markdown', content: joined});
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (otherFence) {
      mdBuffer.push(line);
      if (isClosingFence(trimmed, otherFence.char, otherFence.len)) {
        otherFence = null;
      }
      i += 1;
      continue;
    }

    const openCards = isReplyCardsOpenLine(trimmed);
    if (openCards) {
      flushMarkdown();
      const bodyLines: string[] = [];
      let closed = false;
      i += 1;
      while (i < lines.length) {
        if (isClosingFence(lines[i].trim(), '`', openCards.ticks)) {
          closed = true;
          i += 1;
          break;
        }
        bodyLines.push(lines[i]);
        i += 1;
      }

      const currentIdx = blockIndex++;
      const rawBody = bodyLines.join('\n');
      if (!closed && streaming) {
        segments.push({kind: 'reply-cards-loading', blockIndex: currentIdx});
        continue;
      }

      const parsed = normalizeParsedPayload(rawBody);
      if (parsed) {
        segments.push({kind: 'reply-cards', blockIndex: currentIdx, data: parsed});
      } else {
        segments.push({
          kind: 'reply-cards-fallback',
          blockIndex: currentIdx,
          raw: rawBody,
          fallbackText: buildFallbackReadableText(rawBody),
        });
      }
      continue;
    }

    // Prevent raw ```vela-reply-... flicker at EOF while streaming.
    if (streaming && i === lines.length - 1 && isPartialStreamingReplyCardsFence(trimmed)) {
      flushMarkdown();
      segments.push({kind: 'reply-cards-loading', blockIndex: blockIndex++});
      i += 1;
      continue;
    }

    const otherOpen = trimmed.match(/^(`{3,}|~{3,})/);
    if (otherOpen) {
      otherFence = {
        char: otherOpen[1][0] as '`' | '~',
        len: otherOpen[1].length,
      };
    }

    mdBuffer.push(line);
    i += 1;
  }

  flushMarkdown();
  return segments;
}

export function hasReplyCardsBlock(content: string): boolean {
  return parseReplyCardsMarkdown(content).some(seg => seg.kind === 'reply-cards');
}

export function countParsedReplyCardLines(content: string): number {
  let total = 0;
  for (const seg of parseReplyCardsMarkdown(content)) {
    if (seg.kind !== 'reply-cards') continue;
    for (const option of seg.data.options) {
      total += option.lines.length;
    }
  }
  return total;
}

const REVISION_PREFIX_RE = /^>\s*引用(?:\s+(\d{2}:\d{2}))?\s*第\s*(\d+)\s*句｜(.+)\n([\s\S]+)$/;

export function formatRevisionDisplayPrompt(
  quote: {sourceTime: string; displayNumber: number; foreignText: string},
  request: string,
): string {
  const singleLineForeign = quote.foreignText.replace(/\s+/g, ' ').trim();
  const timePart = quote.sourceTime.trim() ? ` ${quote.sourceTime.trim()}` : '';
  return `> 引用${timePart} 第 ${quote.displayNumber} 句｜${singleLineForeign}\n${request.trim()}`;
}

export function parseRevisionDisplayPrompt(content: string): ParsedUserRevisionPrompt | null {
  const normalized = content.replace(/\r\n?/g, '\n').trim();
  const match = normalized.match(REVISION_PREFIX_RE);
  if (!match) return null;
  const sourceTime = (match[1] ?? '').trim();
  const displayNumber = Number(match[2]);
  const foreignText = match[3].trim();
  const request = match[4].trim();
  if (!Number.isInteger(displayNumber) || displayNumber < 1 || !foreignText || !request) {
    return null;
  }
  return {sourceTime, displayNumber, foreignText, request};
}

export function buildRevisionModelPrompt(
  quote: {
    displayNumber: number;
    strategy: string;
    foreignText: string;
    chineseMeaning: string;
  },
  request: string,
): string {
  const parts = [
    `请仅针对以下原句按要求改写（保留原意与既有事实，不要改写其他句子）：`,
    `- 原策略：${quote.strategy || '推荐回复'}`,
    `- 原句序号：第 ${quote.displayNumber} 句`,
    `- 原外文：${quote.foreignText.trim()}`,
    ...(quote.chineseMeaning.trim() ? [`- 原中文：${quote.chineseMeaning.trim()}`] : []),
    `- 改写要求：${request.trim()}`,
    `请只用 \`\`\`${VELA_REPLY_CARDS_FENCE} 代码块返回 1 个方案（strategy 可写"改写"），其中 lines 仅包含这 1 句改写后的 foreignText 与 chineseMeaning。`,
  ];
  return parts.join('\n');
}

function truncateText(raw: string, maxChars: number): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1)}…`;
}

export function buildChatBotContextSummary(params: {
  platformLabel: string;
  thread: Pick<
    ChatThread,
    'id' | 'peerName' | 'peerPhone' | 'peerJid' | 'customerId' | 'customer' | 'detectedLang' | 'lastPreview'
  >;
  linkedCustomer?: Pick<ChatCustomerDetail, 'id' | 'name' | 'contact' | 'language' | 'currency'> | null;
  preferredLang: ChatForeignLanguage;
  messages?: readonly Pick<ChatMessage, 'direction' | 'bodyText' | 'translatedText' | 'deletedAt'>[];
}): string {
  const {platformLabel, thread, linkedCustomer, preferredLang, messages = []} = params;
  const displayName = linkedCustomer?.name || threadDisplayTitle(thread);
  const langName = chatLanguageLabel(preferredLang) || preferredLang;

  const coordParts = [
    `threadId=${thread.id}`,
    `平台=${platformLabel}`,
    `客户=${displayName}`,
    ...(thread.peerPhone.trim() ? [`号码=${thread.peerPhone.trim()}`] : []),
    ...(thread.customerId ? [`customerId=${thread.customerId}`] : ['customerId=未关联']),
    `推荐回复外语=${langName}(${preferredLang})`,
  ];

  const recentLines: string[] = [];
  let totalChars = 0;
  const validMessages = messages.filter(
    msg => !msg.deletedAt && Boolean(msg.bodyText.trim() || msg.translatedText.trim()),
  );
  const tail = validMessages.slice(-MAX_RECENT_MESSAGES_IN_CONTEXT);
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const msg = tail[i];
    const speaker = msg.direction === 'in' ? '客户' : '我方';
    const body = truncateText(msg.bodyText || msg.translatedText, MAX_SINGLE_MESSAGE_CHARS);
    const trans =
      msg.direction === 'in' &&
      msg.translatedText.trim() &&
      msg.translatedText.trim() !== msg.bodyText.trim()
        ? `（译：${truncateText(msg.translatedText, 80)}）`
        : '';
    const line = `${speaker}: ${body}${trans}`;
    if (totalChars + line.length > MAX_TOTAL_MESSAGES_CHARS && recentLines.length > 0) break;
    recentLines.push(line);
    totalChars += line.length;
  }
  recentLines.reverse();

  if (recentLines.length === 0 && thread.lastPreview.trim()) {
    recentLines.push(`最近摘要: ${truncateText(thread.lastPreview, MAX_SINGLE_MESSAGE_CHARS)}`);
  }

  const sections = [
    `会话坐标：${coordParts.join(' | ')}`,
    ...(recentLines.length > 0 ? [`最近聊天：\n${recentLines.join('\n')}`] : []),
    '工具与安全：如需更早聊天记录、客户档案、订单或知识库，可自由调用 vela_* 工具。红线：绝不自动向客户发消息，外文回复仅供业务员手动点填入或复制。',
    `输出协议：需要给出可直接发给客户的外文回复方案或按引用改写某句时，在回复中附带 \`\`\`${VELA_REPLY_CARDS_FENCE} JSON 代码块（前后可配简洁中文说明）：{"diagnosis":"可选简短策略诊断","unverifiedItems":["可选待核实项"],"options":[{"strategy":"策略名","lines":[{"foreignText":"外文句","chineseMeaning":"对应中文"}]}]}。纯策略问答、查单或改 CRM 且不需要外文草稿时，直接用自然中文 Markdown 回复即可。按引用改写单句时，只返回 1 个方案、1 句改写结果并保留原意与事实。`,
  ];

  return sections.join('\n');
}
