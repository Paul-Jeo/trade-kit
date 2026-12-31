import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import type {BotChatMessage} from '../bot-types.ts';
import type {ChatSuggestionRecord} from '../chat-types.ts';
import {
  buildBotTimelineItems,
  buildRevisionQuoteFromCard,
  countSuggestionDisplayLines,
  countUsedLinesInOption,
  isSuggestionRoundExpanded,
  lineUsageKey,
  markLinesUsed,
  resolveBoundRevisionQuote,
  resolveDisplayLines,
  resolveLatestSuggestionId,
  resolveRevisionDisplayNumber,
  toApiRevisionTarget,
  type UsedReplyLinesMap,
} from './chat-reply-cards-state.ts';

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

test('buildBotTimelineItems interleaves Bot Q&A and suggestion rounds by createdAt with deterministic tie-breaking', () => {
  const sug1 = makeSuggestion({id: 'sug-1', createdAt: '2026-12-31T06:08:00Z'});
  const msgUser = makeBotMsg({id: 'bm-u1', role: 'user', createdAt: '2026-12-31T06:12:00Z'});
  const msgBot = makeBotMsg({
    id: 'bm-a1',
    role: 'assistant',
    content: '可以先问数量。',
    createdAt: '2026-12-31T06:12:00Z',
  });
  const sug2 = makeSuggestion({id: 'sug-2', createdAt: '2026-12-31T06:16:00Z'});
  const rev1 = makeSuggestion({
    id: 'sug-rev-1',
    userIntent: '再短一点',
    createdAt: '2026-12-31T06:16:00Z',
    metadata: {
      revisionOf: {
        suggestionId: 'sug-2',
        optionIndex: 0,
        lineIndex: 1,
        strategy: '轻松口语',
        foreignText: 'Roughly how many units?',
        chineseMeaning: '你大概需要多少件？',
      },
    },
  });

  // Pass intentionally out-of-order inputs to prove deterministic sorting.
  const timeline = buildBotTimelineItems([rev1, sug2, sug1], [msgUser, msgBot]);
  assert.deepEqual(
    timeline.map(item => (item.kind === 'suggestion' ? `sug:${item.record.id}` : `bot:${item.messages.map(m => m.id).join('+')}`)),
    ['sug:sug-1', 'bot:bm-u1+bm-a1', 'sug:sug-2', 'sug:sug-rev-1'],
  );

  // Latest round defaults to expanded; earlier rounds default to collapsed unless toggled open.
  const latestId = resolveLatestSuggestionId(timeline);
  assert.equal(latestId, 'sug-rev-1');
  assert.equal(isSuggestionRoundExpanded('sug-1', latestId, {}), false);
  assert.equal(isSuggestionRoundExpanded('sug-2', latestId, {}), false);
  assert.equal(isSuggestionRoundExpanded('sug-rev-1', latestId, {}), true);
  assert.equal(isSuggestionRoundExpanded('sug-1', latestId, {'sug-1': true}), true);
  assert.equal(isSuggestionRoundExpanded('sug-rev-1', latestId, {'sug-rev-1': false}), false);
});

test('per-line usage counts deduplicate strictly on real success, support legacy/single-line records, and never use adoptedIndex', () => {
  // Legacy option without `lines` degrades to 1 display line.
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

  // Even when adoptedIndex === 0, initial used count is 0 (no coloring from adoptedIndex!).
  let used: UsedReplyLinesMap = {};
  assert.equal(countUsedLinesInOption(used, 'sug-legacy', 0, 1), 0);

  // Multi-line success marks exact line only; repeating same line deduplicates.
  used = markLinesUsed(used, {suggestionId: 'sug-1', optionIndex: 0, lineIndices: [1], action: 'fill'});
  assert.equal(used[lineUsageKey('sug-1', 0, 1)], 'fill');
  assert.equal(used[lineUsageKey('sug-1', 0, 0)], undefined);
  assert.equal(countUsedLinesInOption(used, 'sug-1', 0, 3), 1);

  used = markLinesUsed(used, {suggestionId: 'sug-1', optionIndex: 0, lineIndices: [1], action: 'copy'});
  assert.equal(used[lineUsageKey('sug-1', 0, 1)], 'copy');
  assert.equal(countUsedLinesInOption(used, 'sug-1', 0, 3), 1);

  // Whole-group action marks all lines in the option.
  used = markLinesUsed(used, {suggestionId: 'sug-1', optionIndex: 0, lineIndices: [0, 1, 2], action: 'fill'});
  assert.equal(countUsedLinesInOption(used, 'sug-1', 0, 3), 3);

  // Verify ChatSuggestionResultBlock.tsx never references adoptedIndex or is-adopted.
  const componentSrc = readFileSync(new URL('./ChatSuggestionResultBlock.tsx', import.meta.url), 'utf8');
  assert.equal(/\badoptedIndex\b|is-adopted|已采用/.test(componentSrc), false);
});

test('revision quote binds explicit coordinates, chains follow-up revisions as 0/0, and isolates across threads/scopes', () => {
  const original = makeSuggestion({id: 'sug-orig', threadId: 'thr-a'});
  const rev1 = makeSuggestion({
    id: 'sug-r1',
    threadId: 'thr-a',
    suggestions: [
      {
        strategy: '改写',
        foreignText: 'About how many units?',
        chineseMeaning: '大概多少件？',
        lines: [{foreignText: 'About how many units?', chineseMeaning: '大概多少件？'}],
      },
    ],
    metadata: {
      revisionOf: {
        suggestionId: 'sug-orig',
        optionIndex: 0,
        lineIndex: 1,
        strategy: '轻松口语',
        foreignText: 'Roughly how many units?',
        chineseMeaning: '你大概需要多少件？',
      },
    },
  });
  const byId = new Map<string, ChatSuggestionRecord>([
    [original.id, original],
    [rev1.id, rev1],
  ]);

  // Multi-line quote binds explicit optionIndex=0, lineIndex=1 and displayNumber=2.
  const quoteOrig = buildRevisionQuoteFromCard({
    threadId: 'thr-a',
    waAccountId: 'acc-1',
    record: original,
    optionIndex: 0,
    lineIndex: 1,
    byId,
  });
  assert.ok(quoteOrig);
  assert.deepEqual(toApiRevisionTarget(quoteOrig), {
    suggestionId: 'sug-orig',
    optionIndex: 0,
    lineIndex: 1,
  });
  assert.equal(quoteOrig.displayNumber, 2);

  // Follow-up revision on a revision card targets the new record at optionIndex=0, lineIndex=0 while preserving displayNumber=2.
  assert.equal(resolveRevisionDisplayNumber(rev1, byId), 2);
  const quoteFollowup = buildRevisionQuoteFromCard({
    threadId: 'thr-a',
    waAccountId: 'acc-1',
    record: rev1,
    optionIndex: 0,
    lineIndex: 0,
    byId,
  });
  assert.ok(quoteFollowup);
  assert.deepEqual(toApiRevisionTarget(quoteFollowup), {
    suggestionId: 'sug-r1',
    optionIndex: 0,
    lineIndex: 0,
  });
  assert.equal(quoteFollowup.displayNumber, 2);

  // Scope, account, detach & thread isolation: a quote stored for thr-a/acc-1 never leaks into thr-b, acc-2, or detached mode.
  assert.equal(resolveBoundRevisionQuote(quoteOrig, true, 'thr-a', 'acc-1')?.suggestionId, 'sug-orig');
  assert.equal(resolveBoundRevisionQuote(quoteOrig, true, 'thr-b', 'acc-1'), null);
  assert.equal(resolveBoundRevisionQuote(quoteOrig, true, 'thr-a', 'acc-2'), null);
  assert.equal(resolveBoundRevisionQuote(quoteOrig, false, 'thr-a', 'acc-1'), null);
});
