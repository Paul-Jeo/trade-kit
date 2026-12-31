import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import type {BotChatMessage} from '../bot-types.ts';
import type {ChatSuggestionRecord} from '../chat-types.ts';
import {
  buildUnifiedTimelineItems,
  cardScopeIdForBotBlock,
  cardScopeIdForLegacySuggestion,
  clearReplyCardQuote,
  clearReplyCardQuoteIfMatches,
  countSuggestionDisplayLines,
  countUsedLinesInOption,
  findRevisionSourceLocation,
  getBoundReplyCardQuote,
  isCardsRoundExpanded,
  lineUsageKey,
  markLinesUsed,
  migrateStreamingCardUsage,
  migrateStreamingInlineFailure,
  optionGroupKey,
  resolveDisplayLines,
  resolveLatestCardsRoundId,
  resolveRetryLineIndices,
  restoreReplyCardQuoteIfEmpty,
  setReplyCardQuote,
  streamTurnMessageId,
  wholeGroupActionKey,
  type ChatReplyCardQuoteStore,
  type ChatReplyCardQuoteTarget,
  type ReplyCardInlineFailure,
  type UsedReplyLinesMap,
} from './chat-reply-cards-state.ts';
import {formatRevisionDisplayPrompt} from './reply-cards-markdown.ts';

function makeSuggestion(overrides: Partial<ChatSuggestionRecord> = {}): ChatSuggestionRecord {
  return {
    id: 'sug-1',
    threadId: 'thr-1',
    triggerMessageId: null,
    userIntent: '先问数量和收货地',
    targetLang: 'en',
    suggestions: [
      {
        strategy: '轻松口语',
        foreignText: 'Sure, happy to help!\nRoughly how many units?\nAn estimate is fine.',
        chineseMeaning: '好的！大概多少件？估个数就行。',
        lines: [
          {foreignText: 'Sure, happy to help!', chineseMeaning: '好的，很乐意帮忙！'},
          {foreignText: 'Roughly how many units?', chineseMeaning: '你大概需要多少件？'},
          {foreignText: 'An estimate is fine.', chineseMeaning: '现在给个大概数字就行。'},
        ],
      },
    ],
    adoptedIndex: null,
    provider: 'codex',
    createdAt: '2026-12-31T06:08:00Z',
    ...overrides,
  };
}

function makeBotMsg(overrides: Partial<BotChatMessage> = {}): BotChatMessage {
  return {
    id: 'bm-1',
    chatId: 'bot-chat-1',
    botId: 'bot-1',
    role: 'user',
    content: '一下问两件事，会不会太急？',
    status: 'done',
    createdAt: '2026-12-31T06:12:00Z',
    ...overrides,
  };
}

test('buildUnifiedTimelineItems interleaves legacy suggestions and Bot exchanges, collapsing only earlier card rounds', () => {
  const legacySug = makeSuggestion({id: 'sug-early', createdAt: '2026-12-31T06:08:00Z'});
  const qaUser = makeBotMsg({id: 'bm-u1', role: 'user', createdAt: '2026-12-31T06:12:00Z'});
  const qaBot = makeBotMsg({
    id: 'bm-a1',
    role: 'assistant',
    content: '可以先问数量，再问目的港。',
    createdAt: '2026-12-31T06:12:05Z',
  });
  const draftUser = makeBotMsg({
    id: 'bm-u2',
    role: 'user',
    content: '那就先问数量，语气轻松点。',
    createdAt: '2026-12-31T06:16:00Z',
  });
  const draftBot = makeBotMsg({
    id: 'bm-a2',
    role: 'assistant',
    content: [
      '给你整理了 2 句：',
      '```vela-reply-cards',
      JSON.stringify({
        options: [
          {
            strategy: '轻松口语',
            lines: [
              {foreignText: 'Sure, happy to help!', chineseMeaning: '好的，很乐意帮忙！'},
              {foreignText: 'Roughly how many units?', chineseMeaning: '你大概需要多少件？'},
            ],
          },
        ],
      }),
      '```',
    ].join('\n'),
    createdAt: '2026-12-31T06:16:05Z',
  });

  const timeline = buildUnifiedTimelineItems([legacySug], [draftUser, draftBot, qaUser, qaBot]);
  assert.deepEqual(
    timeline.map(item => item.id),
    ['legacy:sug-early', 'bot:bm-u1:bm-a1', 'bot:bm-u2:bm-a2'],
  );

  // Latest round with reply cards defaults expanded; earlier card rounds default collapsed unless toggled.
  const latestId = resolveLatestCardsRoundId(timeline);
  assert.equal(latestId, 'bot:bm-u2:bm-a2');
  assert.equal(isCardsRoundExpanded('legacy:sug-early', latestId, {}), false);
  assert.equal(isCardsRoundExpanded('bot:bm-u2:bm-a2', latestId, {}), true);
  assert.equal(isCardsRoundExpanded('legacy:sug-early', latestId, {'legacy:sug-early': true}), true);
  assert.equal(isCardsRoundExpanded('bot:bm-u2:bm-a2', latestId, {'bot:bm-u2:bm-a2': false}), false);
});

test('per-line usage counts deduplicate strictly on real success, support legacy single-line options, and never color via adoptedIndex', () => {
  const legacyRecord = makeSuggestion({
    id: 'sug-legacy',
    adoptedIndex: 0,
    suggestions: [
      {
        strategy: '稳健报盘',
        foreignText: 'We can ship in 12 days.',
        chineseMeaning: '我们可以在 12 天内发货。',
      },
    ],
  });
  assert.equal(resolveDisplayLines(legacyRecord.suggestions[0]).length, 1);
  assert.equal(countSuggestionDisplayLines(legacyRecord), 1);

  const botScopeId = cardScopeIdForBotBlock('bm-a2', 0);
  const revScopeId = cardScopeIdForBotBlock('bm-a3', 0);
  let used: UsedReplyLinesMap = {};
  assert.equal(countUsedLinesInOption(used, cardScopeIdForLegacySuggestion('sug-legacy'), 0, 1), 0);

  // Single-line fill marks exact line only; copying same line deduplicates count.
  used = markLinesUsed(used, {cardScopeId: botScopeId, optionIndex: 0, lineIndices: [1], action: 'fill'});
  assert.equal(used[lineUsageKey(botScopeId, 0, 1)], 'fill');
  assert.equal(used[lineUsageKey(botScopeId, 0, 0)], undefined);
  assert.equal(countUsedLinesInOption(used, botScopeId, 0, 3), 1);

  used = markLinesUsed(used, {cardScopeId: botScopeId, optionIndex: 0, lineIndices: [1], action: 'copy'});
  assert.equal(used[lineUsageKey(botScopeId, 0, 1)], 'copy');
  assert.equal(countUsedLinesInOption(used, botScopeId, 0, 3), 1);

  // Revision card usage stays strictly independent from original card usage.
  assert.equal(countUsedLinesInOption(used, revScopeId, 0, 1), 0);

  // Whole-group action marks all lines in the option.
  used = markLinesUsed(used, {cardScopeId: botScopeId, optionIndex: 0, lineIndices: [0, 1, 2], action: 'fill'});
  assert.equal(countUsedLinesInOption(used, botScopeId, 0, 3), 3);

  const componentSrc = readFileSync(new URL('./ChatSuggestionResultBlock.tsx', import.meta.url), 'utf8');
  assert.equal(/\badoptedIndex\b|is-adopted|已采用/.test(componentSrc), false);
});

test('quote store isolates strictly by (sessionKey, waAccountId, threadId) and detached state', () => {
  const quoteA: ChatReplyCardQuoteTarget = {
    sessionKey: 'user-1:admin',
    waAccountId: 'acc-1',
    threadId: 'thr-a',
    sourceKind: 'bot',
    messageId: 'bm-a2',
    blockIndex: 0,
    optionIndex: 0,
    lineIndex: 1,
    displayNumber: 2,
    strategy: '轻松口语',
    foreignText: 'Roughly how many units?',
    chineseMeaning: '你大概需要多少件？',
    sourceCreatedAt: '2026-12-31T06:16:05Z',
  };

  let store: ChatReplyCardQuoteStore = {};
  store = setReplyCardQuote(store, quoteA);

  // Same session + account + thread + bound returns the locked quote (survives tab switches).
  assert.equal(
    getBoundReplyCardQuote(store, {
      sessionKey: 'user-1:admin',
      waAccountId: 'acc-1',
      threadId: 'thr-a',
      boundToThread: true,
    })?.foreignText,
    'Roughly how many units?',
  );

  // Different thread, account, session, or detached mode never leaks quoteA.
  assert.equal(
    getBoundReplyCardQuote(store, {
      sessionKey: 'user-1:admin',
      waAccountId: 'acc-1',
      threadId: 'thr-b',
      boundToThread: true,
    }),
    null,
  );
  assert.equal(
    getBoundReplyCardQuote(store, {
      sessionKey: 'user-1:admin',
      waAccountId: 'acc-2',
      threadId: 'thr-a',
      boundToThread: true,
    }),
    null,
  );
  assert.equal(
    getBoundReplyCardQuote(store, {
      sessionKey: 'user-2:member',
      waAccountId: 'acc-1',
      threadId: 'thr-a',
      boundToThread: true,
    }),
    null,
  );
  assert.equal(
    getBoundReplyCardQuote(store, {
      sessionKey: 'user-1:admin',
      waAccountId: 'acc-1',
      threadId: 'thr-a',
      boundToThread: false,
    }),
    null,
  );

  store = clearReplyCardQuote(store, {
    sessionKey: 'user-1:admin',
    waAccountId: 'acc-1',
    threadId: 'thr-a',
  });
  assert.equal(
    getBoundReplyCardQuote(store, {
      sessionKey: 'user-1:admin',
      waAccountId: 'acc-1',
      threadId: 'thr-a',
      boundToThread: true,
    }),
    null,
  );
});

test('findRevisionSourceLocation resolves original bot card and legacy card coordinates for jump-back', () => {
  const draftUser = makeBotMsg({
    id: 'bm-u1',
    role: 'user',
    content: '起草一版回复',
    createdAt: '2026-12-31T06:16:00Z',
  });
  const draftBot = makeBotMsg({
    id: 'bm-a1',
    role: 'assistant',
    content: [
      '```vela-reply-cards',
      JSON.stringify({
        options: [
          {
            strategy: '轻松口语',
            lines: [
              {foreignText: 'Sure, happy to help!', chineseMeaning: '好的！'},
              {foreignText: 'Roughly how many units?', chineseMeaning: '大概需要多少件？'},
            ],
          },
        ],
      }),
      '```',
    ].join('\n'),
    createdAt: '2026-12-31T06:16:05Z',
  });
  const revUser = makeBotMsg({
    id: 'bm-u2',
    role: 'user',
    content: formatRevisionDisplayPrompt(
      {sourceTime: '14:16', displayNumber: 2, foreignText: 'Roughly how many units?'},
      '再短一点',
    ),
    createdAt: '2026-12-31T06:18:00Z',
  });
  const revBot = makeBotMsg({
    id: 'bm-a2',
    role: 'assistant',
    content: [
      '```vela-reply-cards',
      JSON.stringify({
        options: [
          {
            strategy: '改写',
            lines: [{foreignText: 'About how many units?', chineseMeaning: '大概多少件？'}],
          },
        ],
      }),
      '```',
    ].join('\n'),
    createdAt: '2026-12-31T06:18:05Z',
  });

  const timeline = buildUnifiedTimelineItems([], [draftUser, draftBot, revUser, revBot]);
  const loc = findRevisionSourceLocation({
    exchangeIndex: 1,
    timelineItems: timeline,
    userMessageContent: revUser.content,
  });

  assert.ok(loc);
  const expectedScope = cardScopeIdForBotBlock('bm-a1', 0);
  assert.equal(loc.roundId, 'bot:bm-u1:bm-a1');
  assert.equal(loc.cardScopeId, expectedScope);
  assert.equal(loc.groupKey, optionGroupKey(expectedScope, 0));
  assert.equal(loc.lineIndex, 1);
  assert.equal(loc.lineKey, lineUsageKey(expectedScope, 0, 1));
});

test('BLOCKER 1: conditional quote clear and restore preserve newer quotes and restore atomically on empty', () => {
  const quote1: ChatReplyCardQuoteTarget = {
    sessionKey: 'u1:admin',
    waAccountId: 'acc-1',
    threadId: 'thr-a',
    sourceKind: 'bot',
    messageId: 'bm-1',
    blockIndex: 0,
    optionIndex: 0,
    lineIndex: 1,
    displayNumber: 2,
    strategy: '轻松口语',
    foreignText: 'Roughly how many units?',
    chineseMeaning: '大概多少件？',
    sourceCreatedAt: '2026-12-31T06:16:05Z',
  };
  const quote2: ChatReplyCardQuoteTarget = {
    ...quote1,
    lineIndex: 2,
    displayNumber: 3,
    foreignText: 'An estimate is fine.',
  };

  let store: ChatReplyCardQuoteStore = setReplyCardQuote({}, quote1);
  // Clearing when matching removes quote1.
  store = clearReplyCardQuoteIfMatches(store, quote1);
  assert.equal(
    getBoundReplyCardQuote(store, {
      sessionKey: 'u1:admin',
      waAccountId: 'acc-1',
      threadId: 'thr-a',
      boundToThread: true,
    }),
    null,
  );
  // Restoring when empty brings quote1 back.
  store = restoreReplyCardQuoteIfEmpty(store, quote1);
  assert.equal(
    getBoundReplyCardQuote(store, {
      sessionKey: 'u1:admin',
      waAccountId: 'acc-1',
      threadId: 'thr-a',
      boundToThread: true,
    })?.lineIndex,
    1,
  );
  // If user switched to quote2, clearing quote1 or restoring quote1 must never clobber quote2.
  store = setReplyCardQuote(store, quote2);
  store = clearReplyCardQuoteIfMatches(store, quote1);
  store = restoreReplyCardQuoteIfEmpty(store, quote1);
  assert.equal(
    getBoundReplyCardQuote(store, {
      sessionKey: 'u1:admin',
      waAccountId: 'acc-1',
      threadId: 'thr-a',
      boundToThread: true,
    })?.lineIndex,
    2,
  );
});

test('BLOCKER 2: duplicate identical lines resolve exact target via real displayNumber fallback and explicit coordinates', () => {
  const draftUser = makeBotMsg({
    id: 'bm-dup-u1',
    role: 'user',
    content: '给两套礼貌回复',
    createdAt: '2026-12-31T06:16:00Z',
  });
  const draftBot = makeBotMsg({
    id: 'bm-dup-a1',
    role: 'assistant',
    content: [
      '```vela-reply-cards',
      JSON.stringify({
        options: [
          {
            strategy: '方案一',
            lines: [
              {foreignText: 'Thanks!', chineseMeaning: '谢谢！'},
              {foreignText: 'Thanks!', chineseMeaning: '非常感谢！'},
            ],
          },
          {
            strategy: '方案二',
            lines: [{foreignText: 'Thanks!', chineseMeaning: '多谢！'}],
          },
        ],
      }),
      '```',
    ].join('\n'),
    createdAt: '2026-12-31T06:16:05Z',
  });
  const revLine2User = makeBotMsg({
    id: 'bm-dup-u2',
    role: 'user',
    content: formatRevisionDisplayPrompt(
      {sourceTime: '14:16', displayNumber: 2, foreignText: 'Thanks!'},
      '正式一点',
    ),
    createdAt: '2026-12-31T06:17:00Z',
  });
  const revLine2Bot = makeBotMsg({
    id: 'bm-dup-a2',
    role: 'assistant',
    content: '```vela-reply-cards\n{"options":[{"strategy":"改写","lines":[{"foreignText":"Thank you very much!","chineseMeaning":"非常感谢您！"}]}]}\n```',
    createdAt: '2026-12-31T06:17:05Z',
  });

  const timeline = buildUnifiedTimelineItems([], [draftUser, draftBot, revLine2User, revLine2Bot]);
  const scopeId = cardScopeIdForBotBlock('bm-dup-a1', 0);

  // Without explicitTarget (historical reload fallback): real 1-based displayNumber matches line 2 (index 1), NOT line 1 (index 0).
  const locFallback = findRevisionSourceLocation({
    exchangeIndex: 1,
    timelineItems: timeline,
    userMessageContent: revLine2User.content,
  });
  assert.ok(locFallback);
  assert.equal(locFallback.groupKey, optionGroupKey(scopeId, 0));
  assert.equal(locFallback.lineIndex, 1);
  assert.equal(locFallback.lineKey, lineUsageKey(scopeId, 0, 1));

  // Cross-option identical line 1 ("Thanks!") with explicitTarget jumps accurately to option 1, line 0.
  const explicitOpt2: ChatReplyCardQuoteTarget = {
    sessionKey: 'u1:admin',
    waAccountId: 'acc-1',
    threadId: 'thr-a',
    sourceKind: 'bot',
    messageId: 'bm-dup-a1',
    blockIndex: 0,
    optionIndex: 1,
    lineIndex: 0,
    displayNumber: 1,
    strategy: '方案二',
    foreignText: 'Thanks!',
    chineseMeaning: '多谢！',
    sourceCreatedAt: '2026-12-31T06:16:05Z',
  };
  const locExplicit = findRevisionSourceLocation({
    exchangeIndex: 1,
    timelineItems: timeline,
    userMessageContent: formatRevisionDisplayPrompt(
      {sourceTime: '14:16', displayNumber: 1, foreignText: 'Thanks!'},
      '换个说法',
    ),
    explicitTarget: explicitOpt2,
  });
  assert.ok(locExplicit);
  assert.equal(locExplicit.groupKey, optionGroupKey(scopeId, 1));
  assert.equal(locExplicit.lineIndex, 0);
  assert.equal(locExplicit.lineKey, lineUsageKey(scopeId, 1, 0));
});

test('BLOCKER 3: streaming card usage and failure migrate seamlessly to persisted messageId while keeping later turns independent', () => {
  const streamScope = cardScopeIdForBotBlock(streamTurnMessageId('chat-1', 7), 0);
  const otherTurnScope = cardScopeIdForBotBlock('msg-prev', 0);
  const nextTurnScope = cardScopeIdForBotBlock('msg-rev-next', 0);

  let used: UsedReplyLinesMap = {};
  used = markLinesUsed(used, {cardScopeId: otherTurnScope, optionIndex: 0, lineIndices: [0], action: 'copy'});
  used = markLinesUsed(used, {cardScopeId: streamScope, optionIndex: 0, lineIndices: [1], action: 'fill'});

  const migrated = migrateStreamingCardUsage(used, {
    chatId: 'chat-1',
    turnGen: 7,
    finalMessageId: 'msg-final-7',
  });
  const finalScope = cardScopeIdForBotBlock('msg-final-7', 0);
  assert.equal(migrated[lineUsageKey(finalScope, 0, 1)], 'fill');
  assert.equal(migrated[lineUsageKey(streamScope, 0, 1)], undefined);
  assert.equal(migrated[lineUsageKey(otherTurnScope, 0, 0)], 'copy');
  assert.equal(countUsedLinesInOption(migrated, finalScope, 0, 3), 1);
  // Next revision turn has independent usage state.
  assert.equal(countUsedLinesInOption(migrated, nextTurnScope, 0, 1), 0);

  const streamFailure: ReplyCardInlineFailure = {
    key: wholeGroupActionKey(streamScope, 0),
    action: 'fill',
    message: '填入失败',
    cardScopeId: streamScope,
    optionIndex: 0,
    lineIdx: 'all',
    lineCount: 2,
    strategy: '轻松口语',
    text: 'A B',
  };
  const migratedFailure = migrateStreamingInlineFailure(streamFailure, {
    chatId: 'chat-1',
    turnGen: 7,
    finalMessageId: 'msg-final-7',
  });
  assert.equal(migratedFailure?.cardScopeId, finalScope);
  assert.equal(migratedFailure?.key, wholeGroupActionKey(finalScope, 0));
});

test('BLOCKER 4: whole-group failure preserves original lineCount even when top-level foreignText has no newline', () => {
  const scopeId = cardScopeIdForBotBlock('msg-1', 0);
  const failure: ReplyCardInlineFailure = {
    key: wholeGroupActionKey(scopeId, 0),
    action: 'copy',
    message: '复制失败',
    cardScopeId: scopeId,
    optionIndex: 0,
    lineIdx: 'all',
    lineCount: 2,
    strategy: '合并外文',
    text: 'Line A and Line B without newline',
  };
  const indices = resolveRetryLineIndices(failure);
  assert.deepEqual(indices, [0, 1]);

  const used = markLinesUsed({}, {
    cardScopeId: scopeId,
    optionIndex: 0,
    lineIndices: indices,
    action: 'copy',
  });
  assert.equal(countUsedLinesInOption(used, scopeId, 0, 2), 2);
});
