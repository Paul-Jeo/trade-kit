import type {BotChatMessage} from '../bot-types.ts';
import type {
  ChatSuggestionLine,
  ChatSuggestionOption,
  ChatSuggestionRecord,
} from '../chat-types.ts';
import {
  countParsedReplyCardLines,
  hasReplyCardsBlock,
  parseReplyCardsMarkdown,
  parseRevisionDisplayPrompt,
  type ParsedReplyCardOption,
} from './reply-cards-markdown.ts';
import {resolveSuggestionLines} from './chat-right-panel-state.ts';

export type ReplyCardUseAction = 'fill' | 'copy';
export type UsedReplyLinesMap = Readonly<Record<string, ReplyCardUseAction>>;

export interface ReplyCardInlineFailure {
  key: string;
  action: ReplyCardUseAction;
  message: string;
  cardScopeId: string;
  optionIndex: number;
  lineIdx: number | 'all';
  lineCount: number;
  strategy: string;
  text: string;
  targetLang?: string;
}

export interface ChatReplyCardQuoteTarget {
  sessionKey: string;
  waAccountId: string;
  threadId: string;
  sourceKind: 'bot' | 'legacy';
  /** Bot message ID for bot cards, or suggestion ID for legacy suggestion cards. */
  messageId: string;
  blockIndex: number;
  optionIndex: number;
  lineIndex: number;
  displayNumber: number;
  strategy: string;
  foreignText: string;
  chineseMeaning: string;
  sourceCreatedAt: string;
}

export type ChatReplyCardQuoteStore = Record<string, ChatReplyCardQuoteTarget>;

export interface RevisionSourceLocation {
  roundId: string;
  cardScopeId: string;
  groupKey: string;
  lineIndex: number;
  lineKey: string;
  displayNumber: number;
  sourceTime: string;
  foreignText: string;
}

export type UnifiedBotTimelineItem =
  | {
      kind: 'legacySuggestion';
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
      hasReplyCards: boolean;
      replyCardLineCount: number;
      messages: BotChatMessage[];
    };

export function streamTurnMessageId(chatId: string, turnGen: number): string {
  return `stream:${chatId}:${turnGen}`;
}

export function cardScopeIdForBotBlock(messageId: string, blockIndex: number): string {
  return `bot:${messageId}:${blockIndex}`;
}

export function cardScopeIdForLegacySuggestion(suggestionId: string): string {
  return `sug:${suggestionId}`;
}

export function optionGroupKey(cardScopeId: string, optionIndex: number): string {
  return `${cardScopeId}:${optionIndex}`;
}

export function lineUsageKey(
  cardScopeId: string,
  optionIndex: number,
  lineIndex: number,
): string {
  return `${cardScopeId}:${optionIndex}:${lineIndex}`;
}

export function wholeGroupActionKey(cardScopeId: string, optionIndex: number): string {
  return `${cardScopeId}:${optionIndex}:all`;
}

export function quoteStoreKey(
  sessionKey: string,
  waAccountId: string,
  threadId: string,
): string {
  return `${sessionKey}::${waAccountId}::${threadId}`;
}

export function getBoundReplyCardQuote(
  store: ChatReplyCardQuoteStore,
  params: {
    sessionKey: string;
    waAccountId: string;
    threadId: string | null;
    boundToThread: boolean;
  },
): ChatReplyCardQuoteTarget | null {
  const {sessionKey, waAccountId, threadId, boundToThread} = params;
  if (!boundToThread || !threadId) return null;
  const quote = store[quoteStoreKey(sessionKey, waAccountId, threadId)];
  if (!quote) return null;
  if (
    quote.sessionKey !== sessionKey ||
    quote.waAccountId !== waAccountId ||
    quote.threadId !== threadId
  ) {
    return null;
  }
  return quote;
}

export function setReplyCardQuote(
  store: ChatReplyCardQuoteStore,
  quote: ChatReplyCardQuoteTarget,
): ChatReplyCardQuoteStore {
  const key = quoteStoreKey(quote.sessionKey, quote.waAccountId, quote.threadId);
  return {
    ...store,
    [key]: quote,
  };
}

export function isSameReplyCardQuote(
  a: ChatReplyCardQuoteTarget | null | undefined,
  b: ChatReplyCardQuoteTarget | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    a.sessionKey === b.sessionKey &&
    a.waAccountId === b.waAccountId &&
    a.threadId === b.threadId &&
    a.sourceKind === b.sourceKind &&
    a.messageId === b.messageId &&
    a.blockIndex === b.blockIndex &&
    a.optionIndex === b.optionIndex &&
    a.lineIndex === b.lineIndex
  );
}

export function clearReplyCardQuote(
  store: ChatReplyCardQuoteStore,
  params: {sessionKey: string; waAccountId: string; threadId: string},
): ChatReplyCardQuoteStore {
  const key = quoteStoreKey(params.sessionKey, params.waAccountId, params.threadId);
  if (!Object.hasOwn(store, key)) return store;
  const next = {...store};
  delete next[key];
  return next;
}

export function clearReplyCardQuoteIfMatches(
  store: ChatReplyCardQuoteStore,
  expected: ChatReplyCardQuoteTarget,
): ChatReplyCardQuoteStore {
  const key = quoteStoreKey(expected.sessionKey, expected.waAccountId, expected.threadId);
  if (!isSameReplyCardQuote(store[key], expected)) return store;
  const next = {...store};
  delete next[key];
  return next;
}

export function restoreReplyCardQuoteIfEmpty(
  store: ChatReplyCardQuoteStore,
  quote: ChatReplyCardQuoteTarget,
): ChatReplyCardQuoteStore {
  const key = quoteStoreKey(quote.sessionKey, quote.waAccountId, quote.threadId);
  if (store[key]) return store;
  return {
    ...store,
    [key]: quote,
  };
}

/**
 * Normalizes any option (multi-line, single-line, or legacy record without `lines`)
 * into a non-empty list of bilingual line cards when content exists.
 */
export function resolveDisplayLines(
  option:
    | Pick<ChatSuggestionOption, 'foreignText' | 'chineseMeaning' | 'lines'>
    | Pick<ParsedReplyCardOption, 'foreignText' | 'chineseMeaning' | 'lines'>
    | null
    | undefined,
): ChatSuggestionLine[] {
  if (!option) return [];
  const explicit = resolveSuggestionLines(option);
  if (explicit.length > 0) return explicit;
  const foreignText = option.foreignText?.trim() ?? '';
  const chineseMeaning = option.chineseMeaning?.trim() ?? '';
  if (!foreignText && !chineseMeaning) return [];
  return [{foreignText: option.foreignText ?? '', chineseMeaning: option.chineseMeaning ?? ''}];
}

export function countSuggestionDisplayLines(
  record: Pick<ChatSuggestionRecord, 'suggestions'>,
): number {
  let total = 0;
  for (const option of record.suggestions) {
    total += resolveDisplayLines(option).length;
  }
  return total;
}

export function markLinesUsed(
  prev: UsedReplyLinesMap,
  params: {
    cardScopeId: string;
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
    const key = lineUsageKey(params.cardScopeId, params.optionIndex, lineIndex);
    if (next[key] !== params.action) {
      next[key] = params.action;
      changed = true;
    }
  }
  return changed ? next : prev;
}

export function resolveRetryLineIndices(
  failure: Pick<ReplyCardInlineFailure, 'lineIdx' | 'lineCount'>,
): number[] {
  if (failure.lineIdx === 'all') {
    const count =
      Number.isInteger(failure.lineCount) && failure.lineCount > 0 ? failure.lineCount : 1;
    return Array.from({length: count}, (_, i) => i);
  }
  return [failure.lineIdx];
}

export function migrateStreamingCardUsage(
  used: UsedReplyLinesMap,
  params: {chatId: string; turnGen: number; finalMessageId: string},
): UsedReplyLinesMap {
  if (!params.finalMessageId) return used;
  const oldPrefix = `bot:${streamTurnMessageId(params.chatId, params.turnGen)}:`;
  const newPrefix = `bot:${params.finalMessageId}:`;
  let changed = false;
  const next: Record<string, ReplyCardUseAction> = {};
  for (const [key, action] of Object.entries(used)) {
    if (key.startsWith(oldPrefix)) {
      next[`${newPrefix}${key.slice(oldPrefix.length)}`] = action;
      changed = true;
    } else {
      next[key] = action;
    }
  }
  return changed ? next : used;
}

export function migrateStreamingInlineFailure(
  failure: ReplyCardInlineFailure | null,
  params: {chatId: string; turnGen: number; finalMessageId: string},
): ReplyCardInlineFailure | null {
  if (!failure || !params.finalMessageId) return failure;
  const oldPrefix = `bot:${streamTurnMessageId(params.chatId, params.turnGen)}:`;
  if (!failure.cardScopeId.startsWith(oldPrefix)) return failure;
  const newPrefix = `bot:${params.finalMessageId}:`;
  const nextCardScopeId = `${newPrefix}${failure.cardScopeId.slice(oldPrefix.length)}`;
  const nextKey =
    failure.lineIdx === 'all'
      ? wholeGroupActionKey(nextCardScopeId, failure.optionIndex)
      : lineUsageKey(nextCardScopeId, failure.optionIndex, failure.lineIdx);
  return {
    ...failure,
    cardScopeId: nextCardScopeId,
    key: nextKey,
  };
}

export function countUsedLinesInOption(
  used: UsedReplyLinesMap,
  cardScopeId: string,
  optionIndex: number,
  lineCount: number,
): number {
  let count = 0;
  for (let i = 0; i < lineCount; i += 1) {
    if (used[lineUsageKey(cardScopeId, optionIndex, i)]) count += 1;
  }
  return count;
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
      kind: 'legacySuggestion';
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
 * Interleaves legacy read-only `recentSuggestions` and unified multi-turn
 * `bot_chat_messages` chronologically with deterministic tie-breaking.
 */
export function buildUnifiedTimelineItems(
  legacySuggestions: readonly ChatSuggestionRecord[],
  botMessages: readonly BotChatMessage[],
): UnifiedBotTimelineItem[] {
  const raw: RawTimelineEntry[] = [];
  for (let i = 0; i < legacySuggestions.length; i += 1) {
    const record = legacySuggestions[i];
    raw.push({
      kind: 'legacySuggestion',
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
    if (a.kind === 'legacySuggestion' && b.kind === 'legacySuggestion') {
      return a.id.localeCompare(b.id);
    }
    if (a.kind === 'botMessage' && b.kind === 'botMessage') {
      if (a.sourceIndex !== b.sourceIndex) return a.sourceIndex - b.sourceIndex;
      return a.id.localeCompare(b.id);
    }
    return a.kind === 'legacySuggestion' ? -1 : 1;
  });

  const items: UnifiedBotTimelineItem[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (entry.kind === 'legacySuggestion') {
      items.push({
        kind: 'legacySuggestion',
        id: `legacy:${entry.record.id}`,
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
      const assistantContent = next.message.content;
      const hasCards = hasReplyCardsBlock(assistantContent);
      items.push({
        kind: 'botExchange',
        id: `bot:${entry.message.id}:${next.message.id}`,
        createdAt: entry.createdAt,
        timestampMs: entry.timestampMs,
        hasReplyCards: hasCards,
        replyCardLineCount: hasCards ? countParsedReplyCardLines(assistantContent) : 0,
        messages: [entry.message, next.message],
      });
      i += 1;
    } else {
      const hasCards =
        entry.message.role === 'assistant' && hasReplyCardsBlock(entry.message.content);
      items.push({
        kind: 'botExchange',
        id: `bot:${entry.message.id}`,
        createdAt: entry.createdAt,
        timestampMs: entry.timestampMs,
        hasReplyCards: hasCards,
        replyCardLineCount: hasCards ? countParsedReplyCardLines(entry.message.content) : 0,
        messages: [entry.message],
      });
    }
  }
  return items;
}

export function resolveLatestCardsRoundId(
  items: readonly UnifiedBotTimelineItem[],
): string | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.kind === 'legacySuggestion' || (item.kind === 'botExchange' && item.hasReplyCards)) {
      return item.id;
    }
  }
  return null;
}

export function isCardsRoundExpanded(
  roundId: string,
  latestCardsRoundId: string | null,
  overrides: Readonly<Record<string, boolean>>,
): boolean {
  if (Object.hasOwn(overrides, roundId)) {
    return Boolean(overrides[roundId]);
  }
  return roundId === latestCardsRoundId;
}

function normalizeMatchText(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

/**
 * Resolves the source card location for a revision exchange so "返回原版" can
 * expand the original round/group, select the original line card, and scroll smoothly to it.
 */
export function findRevisionSourceLocation(params: {
  exchangeIndex: number;
  timelineItems: readonly UnifiedBotTimelineItem[];
  userMessageContent: string;
  explicitTarget?: ChatReplyCardQuoteTarget | null;
}): RevisionSourceLocation | null {
  const {exchangeIndex, timelineItems, userMessageContent, explicitTarget} = params;
  const parsed = parseRevisionDisplayPrompt(userMessageContent);

  if (explicitTarget) {
    const cardScopeId =
      explicitTarget.sourceKind === 'bot'
        ? cardScopeIdForBotBlock(explicitTarget.messageId, explicitTarget.blockIndex)
        : cardScopeIdForLegacySuggestion(explicitTarget.messageId);
    const matchingItem = timelineItems.find(item => {
      if (explicitTarget.sourceKind === 'legacy') {
        return item.kind === 'legacySuggestion' && item.record.id === explicitTarget.messageId;
      }
      return (
        item.kind === 'botExchange' &&
        item.messages.some(m => m.id === explicitTarget.messageId)
      );
    });
    if (matchingItem) {
      return {
        roundId: matchingItem.id,
        cardScopeId,
        groupKey: optionGroupKey(cardScopeId, explicitTarget.optionIndex),
        lineIndex: explicitTarget.lineIndex,
        lineKey: lineUsageKey(cardScopeId, explicitTarget.optionIndex, explicitTarget.lineIndex),
        displayNumber: explicitTarget.displayNumber,
        sourceTime: formatTimelineClock(explicitTarget.sourceCreatedAt),
        foreignText: explicitTarget.foreignText,
      };
    }
  }

  if (!parsed) return null;
  const targetNorm = normalizeMatchText(parsed.foreignText);
  let fallbackMatch: RevisionSourceLocation | null = null;

  const inspectCandidate = (cand: RevisionSourceLocation, itemTime: string): RevisionSourceLocation | null => {
    if (normalizeMatchText(cand.foreignText) !== targetNorm) return null;
    const numMatch = cand.displayNumber === parsed.displayNumber;
    const timeMatch = !parsed.sourceTime || !itemTime || parsed.sourceTime === itemTime;
    if (numMatch && timeMatch) return cand;
    if (!fallbackMatch) fallbackMatch = cand;
    return null;
  };

  for (let i = exchangeIndex - 1; i >= 0; i -= 1) {
    const item = timelineItems[i];
    if (item.kind === 'legacySuggestion') {
      const cardScopeId = cardScopeIdForLegacySuggestion(item.record.id);
      const itemTime = formatTimelineClock(item.createdAt);
      for (let optIdx = 0; optIdx < item.record.suggestions.length; optIdx += 1) {
        const lines = resolveDisplayLines(item.record.suggestions[optIdx]);
        for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
          const exact = inspectCandidate(
            {
              roundId: item.id,
              cardScopeId,
              groupKey: optionGroupKey(cardScopeId, optIdx),
              lineIndex: lineIdx,
              lineKey: lineUsageKey(cardScopeId, optIdx, lineIdx),
              displayNumber: lineIdx + 1,
              sourceTime: itemTime,
              foreignText: lines[lineIdx].foreignText,
            },
            itemTime,
          );
          if (exact) return exact;
        }
      }
      continue;
    }

    const prevUserMsg = item.messages.find(m => m.role === 'user') ?? null;
    const prevParsedRevision = prevUserMsg ? parseRevisionDisplayPrompt(prevUserMsg.content) : null;

    for (const msg of item.messages) {
      if (msg.role !== 'assistant') continue;
      const itemTime = formatTimelineClock(msg.createdAt);
      for (const seg of parseReplyCardsMarkdown(msg.content)) {
        if (seg.kind !== 'reply-cards') continue;
        const cardScopeId = cardScopeIdForBotBlock(msg.id, seg.blockIndex);
        const isPrevSingleRevision =
          Boolean(prevParsedRevision) &&
          seg.data.options.length === 1 &&
          seg.data.options[0].lines.length === 1;
        for (let optIdx = 0; optIdx < seg.data.options.length; optIdx += 1) {
          const lines = seg.data.options[optIdx].lines;
          for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
            const candidateDisplayNumber = isPrevSingleRevision
              ? prevParsedRevision!.displayNumber
              : lineIdx + 1;
            const exact = inspectCandidate(
              {
                roundId: item.id,
                cardScopeId,
                groupKey: optionGroupKey(cardScopeId, optIdx),
                lineIndex: lineIdx,
                lineKey: lineUsageKey(cardScopeId, optIdx, lineIdx),
                displayNumber: candidateDisplayNumber,
                sourceTime: itemTime,
                foreignText: lines[lineIdx].foreignText,
              },
              itemTime,
            );
            if (exact) return exact;
          }
        }
      }
    }
  }

  return fallbackMatch;
}
