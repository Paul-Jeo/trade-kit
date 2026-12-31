import type {BotChatMessage} from '../bot-types.ts';
import type {
  ChatSuggestionLine,
  ChatSuggestionOption,
  ChatSuggestionRecord,
  ChatSuggestionRevision,
  ChatSuggestionRevisionTarget,
} from '../chat-types.ts';
import {resolveSuggestionLines} from './chat-right-panel-state.ts';

export type ReplyCardUseAction = 'fill' | 'copy';
export type UsedReplyLinesMap = Readonly<Record<string, ReplyCardUseAction>>;

export interface ReplyCardInlineFailure {
  key: string;
  action: ReplyCardUseAction;
  message: string;
  suggestionId: string;
  optionIndex: number;
  lineIdx: number | 'all';
  text: string;
}

export interface RevisionQuoteTarget {
  threadId: string;
  suggestionId: string;
  optionIndex: number;
  lineIndex: number;
  isMultiLine: boolean;
  displayNumber: number;
  strategy: string;
  foreignText: string;
  chineseMeaning: string;
  sourceCreatedAt: string;
}

export type BotTimelineItem =
  | {
      kind: 'suggestion';
      id: string;
      createdAt: string;
      timestampMs: number;
      record: ChatSuggestionRecord;
    }
  | {
      kind: 'botExchange';
      id: string;
      createdAt: string;
      timestampMs: number;
      messages: BotChatMessage[];
    };

export function optionGroupKey(suggestionId: string, optionIndex: number): string {
  return `${suggestionId}:${optionIndex}`;
}

export function lineUsageKey(
  suggestionId: string,
  optionIndex: number,
  lineIndex: number,
): string {
  return `${suggestionId}:${optionIndex}:${lineIndex}`;
}

export function wholeGroupActionKey(suggestionId: string, optionIndex: number): string {
  return `${suggestionId}:${optionIndex}:all`;
}

/**
 * Normalizes any option (multi-line, single-line, or legacy record without `lines`)
 * into a non-empty list of bilingual line cards when content exists.
 */
export function resolveDisplayLines(
  option: Pick<ChatSuggestionOption, 'foreignText' | 'chineseMeaning' | 'lines'> | null | undefined,
): ChatSuggestionLine[] {
  if (!option) return [];
  const explicit = resolveSuggestionLines(option);
  if (explicit.length > 0) return explicit;
  const foreignText = option.foreignText?.trim() ?? '';
  const chineseMeaning = option.chineseMeaning?.trim() ?? '';
  if (!foreignText && !chineseMeaning) return [];
  return [{foreignText: option.foreignText ?? '', chineseMeaning: option.chineseMeaning ?? ''}];
}

export function countSuggestionDisplayLines(record: Pick<ChatSuggestionRecord, 'suggestions'>): number {
  let total = 0;
  for (const option of record.suggestions) {
    total += resolveDisplayLines(option).length;
  }
  return total;
}

export function markLinesUsed(
  prev: UsedReplyLinesMap,
  params: {
    suggestionId: string;
    optionIndex: number;
    lineIndices: readonly number[];
    action: ReplyCardUseAction;
  },
): UsedReplyLinesMap {
  if (params.lineIndices.length === 0) return prev;
  let changed = false;
  const next: Record<string, ReplyCardUseAction> = {...prev};
  for (const lineIndex of params.lineIndices) {
    if (!Number.isInteger(lineIndex) || lineIndex < 0) continue;
    const key = lineUsageKey(params.suggestionId, params.optionIndex, lineIndex);
    if (next[key] !== params.action) {
      next[key] = params.action;
      changed = true;
    }
  }
  return changed ? next : prev;
}

export function countUsedLinesInOption(
  used: UsedReplyLinesMap,
  suggestionId: string,
  optionIndex: number,
  lineCount: number,
): number {
  let count = 0;
  for (let i = 0; i < lineCount; i += 1) {
    if (used[lineUsageKey(suggestionId, optionIndex, i)]) count += 1;
  }
  return count;
}

export function toApiRevisionTarget(
  quote: Pick<RevisionQuoteTarget, 'suggestionId' | 'optionIndex' | 'lineIndex'>,
): ChatSuggestionRevisionTarget {
  return {
    suggestionId: quote.suggestionId,
    optionIndex: quote.optionIndex,
    lineIndex: quote.lineIndex,
  };
}

export function resolveRevisionDisplayNumber(
  record: ChatSuggestionRecord,
  byId: ReadonlyMap<string, ChatSuggestionRecord>,
): number {
  const seen = new Set<string>([record.id]);
  let current: ChatSuggestionRevision | undefined = record.metadata?.revisionOf;
  let fallback = 1;
  while (current) {
    fallback = (current.lineIndex ?? 0) + 1;
    const parent = byId.get(current.suggestionId);
    if (!parent || seen.has(parent.id) || !parent.metadata?.revisionOf) {
      return fallback;
    }
    seen.add(parent.id);
    current = parent.metadata.revisionOf;
  }
  return fallback;
}

export function buildRevisionQuoteFromCard(params: {
  threadId: string;
  record: ChatSuggestionRecord;
  optionIndex: number;
  lineIndex: number;
  byId: ReadonlyMap<string, ChatSuggestionRecord>;
}): RevisionQuoteTarget | null {
  const {threadId, record, optionIndex, lineIndex, byId} = params;
  const option = record.suggestions[optionIndex];
  if (!option) return null;
  const lines = resolveDisplayLines(option);
  const line = lines[lineIndex];
  if (!line) return null;
  const isRevisionRecord = Boolean(record.metadata?.revisionOf);
  const displayNumber = isRevisionRecord
    ? resolveRevisionDisplayNumber(record, byId)
    : lineIndex + 1;
  return {
    threadId,
    suggestionId: record.id,
    optionIndex: isRevisionRecord ? 0 : optionIndex,
    lineIndex: isRevisionRecord ? 0 : lineIndex,
    isMultiLine: lines.length > 1,
    displayNumber,
    strategy: option.strategy,
    foreignText: line.foreignText,
    chineseMeaning: line.chineseMeaning,
    sourceCreatedAt: record.createdAt,
  };
}

export function resolveActiveRevisionQuote(
  quoteByScope: Readonly<Record<string, RevisionQuoteTarget | null | undefined>>,
  scopeKey: string | null,
  threadId: string | null,
): RevisionQuoteTarget | null {
  if (!scopeKey || !threadId) return null;
  const quote = quoteByScope[scopeKey] ?? null;
  if (!quote || quote.threadId !== threadId) return null;
  return quote;
}

function parseTimestampMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

const clockFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatTimelineClock(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return clockFormatter.format(new Date(ms));
}

type RawTimelineEntry =
  | {
      kind: 'suggestion';
      id: string;
      createdAt: string;
      timestampMs: number;
      sourceIndex: number;
      record: ChatSuggestionRecord;
    }
  | {
      kind: 'botMessage';
      id: string;
      createdAt: string;
      timestampMs: number;
      sourceIndex: number;
      message: BotChatMessage;
    };

/**
 * Interleaves ordinary Bot Q&A messages and reply suggestion rounds chronologically
 * using real `createdAt`, with deterministic tie-breaking and user+assistant pairing.
 */
export function buildBotTimelineItems(
  suggestions: readonly ChatSuggestionRecord[],
  botMessages: readonly BotChatMessage[],
): BotTimelineItem[] {
  const raw: RawTimelineEntry[] = [];
  for (let i = 0; i < suggestions.length; i += 1) {
    const record = suggestions[i];
    raw.push({
      kind: 'suggestion',
      id: record.id,
      createdAt: record.createdAt,
      timestampMs: parseTimestampMs(record.createdAt),
      sourceIndex: i,
      record,
    });
  }
  for (let i = 0; i < botMessages.length; i += 1) {
    const message = botMessages[i];
    raw.push({
      kind: 'botMessage',
      id: message.id,
      createdAt: message.createdAt,
      timestampMs: parseTimestampMs(message.createdAt),
      sourceIndex: i,
      message,
    });
  }

  raw.sort((a, b) => {
    if (a.timestampMs !== b.timestampMs) return a.timestampMs - b.timestampMs;
    if (a.kind === 'suggestion' && b.kind === 'suggestion') {
      if (b.record.metadata?.revisionOf?.suggestionId === a.record.id) return -1;
      if (a.record.metadata?.revisionOf?.suggestionId === b.record.id) return 1;
      return a.id.localeCompare(b.id);
    }
    if (a.kind === 'botMessage' && b.kind === 'botMessage') {
      if (a.sourceIndex !== b.sourceIndex) return a.sourceIndex - b.sourceIndex;
      return a.id.localeCompare(b.id);
    }
    // Same exact timestamp across kinds: keep suggestion before follow-up bot message deterministically.
    return a.kind === 'suggestion' ? -1 : 1;
  });

  const items: BotTimelineItem[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (entry.kind === 'suggestion') {
      items.push({
        kind: 'suggestion',
        id: entry.id,
        createdAt: entry.createdAt,
        timestampMs: entry.timestampMs,
        record: entry.record,
      });
      continue;
    }
    const next = raw[i + 1];
    if (
      entry.message.role === 'user' &&
      next &&
      next.kind === 'botMessage' &&
      next.message.role === 'assistant'
    ) {
      items.push({
        kind: 'botExchange',
        id: `${entry.id}:${next.id}`,
        createdAt: entry.createdAt,
        timestampMs: entry.timestampMs,
        messages: [entry.message, next.message],
      });
      i += 1;
    } else {
      items.push({
        kind: 'botExchange',
        id: entry.id,
        createdAt: entry.createdAt,
        timestampMs: entry.timestampMs,
        messages: [entry.message],
      });
    }
  }
  return items;
}

export function resolveLatestSuggestionId(
  items: readonly BotTimelineItem[],
): string | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind === 'suggestion') return item.record.id;
  }
  return null;
}

export function isSuggestionRoundExpanded(
  suggestionId: string,
  latestSuggestionId: string | null,
  overrides: Readonly<Record<string, boolean>>,
): boolean {
  if (Object.hasOwn(overrides, suggestionId)) {
    return Boolean(overrides[suggestionId]);
  }
  return suggestionId === latestSuggestionId;
}
