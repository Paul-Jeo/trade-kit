import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ONE_CLICK_DRAFT_DISPLAY_PROMPT,
  ONE_CLICK_DRAFT_MODEL_PROMPT,
  VELA_REPLY_CARDS_FENCE,
  buildChatBotContextSummary,
  buildRevisionModelPrompt,
  countParsedReplyCardLines,
  formatRevisionDisplayPrompt,
  hasReplyCardsBlock,
  parseReplyCardsMarkdown,
  parseRevisionDisplayPrompt,
} from './reply-cards-markdown.ts';

test('parseReplyCardsMarkdown parses prose interleaved with single and multiple vela-reply-cards blocks', () => {
  const md = [
    '可以先确认数量，再问目的港。',
    '',
    '```vela-reply-cards',
    JSON.stringify({
      diagnosis: '客户刚询价，先轻量确认起订量',
      unverifiedItems: ['请确认首批 MOQ'],
      options: [
        {
          strategy: '轻松口语',
          lines: [
            {foreignText: 'Sure, happy to help!', chineseMeaning: '好的，很乐意帮忙！'},
            {foreignText: 'Roughly how many units do you need?', chineseMeaning: '大概需要多少件？'},
          ],
        },
      ],
    }),
    '```',
    '',
    '如果客户要正式报价，也可以补发下面这句：',
    '',
    '```vela-reply-cards',
    JSON.stringify({
      options: [
        {
          strategy: '正式跟进',
          foreignText: 'Please share your destination port for CIF pricing.',
          chineseMeaning: '请告知目的港以便给您报 CIF 价。',
        },
      ],
    }),
    '```',
  ].join('\n');

  const segments = parseReplyCardsMarkdown(md);
  assert.equal(segments.length, 4);
  assert.equal(segments[0].kind, 'markdown');
  assert.equal(segments[1].kind, 'reply-cards');
  assert.equal(segments[2].kind, 'markdown');
  assert.equal(segments[3].kind, 'reply-cards');

  if (segments[1].kind === 'reply-cards') {
    assert.equal(segments[1].blockIndex, 0);
    assert.equal(segments[1].data.diagnosis, '客户刚询价，先轻量确认起订量');
    assert.deepEqual(segments[1].data.unverifiedItems, ['请确认首批 MOQ']);
    assert.equal(segments[1].data.options[0].lines.length, 2);
  }
  if (segments[3].kind === 'reply-cards') {
    assert.equal(segments[3].blockIndex, 1);
    assert.equal(segments[3].data.options[0].strategy, '正式跟进');
    assert.equal(segments[3].data.options[0].lines.length, 1);
    assert.equal(
      segments[3].data.options[0].lines[0].foreignText,
      'Please share your destination port for CIF pricing.',
    );
  }

  assert.equal(hasReplyCardsBlock(md), true);
  assert.equal(countParsedReplyCardLines(md), 3);
});

test('parseReplyCardsMarkdown masks unclosed and partial fences while streaming without leaking raw JSON', () => {
  const partialFence = '先给你整理一版：\n```vela-reply';
  const segsPartial = parseReplyCardsMarkdown(partialFence, {streaming: true});
  assert.deepEqual(
    segsPartial.map(s => s.kind),
    ['markdown', 'reply-cards-loading'],
  );

  const unclosedJson = [
    '先稳住交期预期：',
    '```vela-reply-cards',
    '{"options":[{"strategy":"稳健","lines":[{"foreignText":"Lead time is 12',
  ].join('\n');
  const segsStreaming = parseReplyCardsMarkdown(unclosedJson, {streaming: true});
  assert.equal(segsStreaming.length, 2);
  assert.equal(segsStreaming[0].kind, 'markdown');
  assert.equal(segsStreaming[1].kind, 'reply-cards-loading');
  assert.equal(
    JSON.stringify(segsStreaming).includes('Lead time is 12'),
    false,
    'streaming loading placeholder must never leak partial raw JSON',
  );

  // Once the closing fence arrives during streaming, seamlessly upgrades to interactive cards.
  const closedStreaming = [
    '先稳住交期预期：',
    '```vela-reply-cards',
    '{"options":[{"strategy":"稳健","lines":[{"foreignText":"Lead time is 12 days.","chineseMeaning":"交期 12 天。"}]}]}',
    '```',
  ].join('\n');
  const segsClosed = parseReplyCardsMarkdown(closedStreaming, {streaming: true});
  assert.deepEqual(
    segsClosed.map(s => s.kind),
    ['markdown', 'reply-cards'],
  );
});

test('parseReplyCardsMarkdown degrades malformed JSON safely and ignores nested non-card code blocks', () => {
  const malformed = [
    '建议如下：',
    '```vela-reply-cards',
    '{"options": [{"strategy": "坏格式", "foreignText": "Hi there", broken',
    '```',
  ].join('\n');
  const segsMalformed = parseReplyCardsMarkdown(malformed, {streaming: false});
  assert.equal(segsMalformed.length, 2);
  assert.equal(segsMalformed[1].kind, 'reply-cards-fallback');
  if (segsMalformed[1].kind === 'reply-cards-fallback') {
    assert.ok(segsMalformed[1].fallbackText.includes('Hi there'));
  }

  // Tolerates trailing commas and `suggestions` alias.
  const trailingComma = [
    '```vela-reply-cards',
    '{"suggestions":[{"strategy":"追单","lines":[{"foreignText":"Any update?","chineseMeaning":"有进展了吗？",},],},]}',
    '```',
  ].join('\n');
  const segsTrailing = parseReplyCardsMarkdown(trailingComma);
  assert.equal(segsTrailing.length, 1);
  assert.equal(segsTrailing[0].kind, 'reply-cards');

  // Non-reply-cards code blocks stay untouched markdown.
  const nestedFence = [
    '```markdown',
    '```vela-reply-cards',
    '{"options":[]}',
    '```',
  ].join('\n');
  const segsNested = parseReplyCardsMarkdown(nestedFence);
  assert.equal(segsNested.length, 1);
  assert.equal(segsNested[0].kind, 'markdown');
});

test('revision prompt format/parse round-trips cleanly and builds concise model prompt', () => {
  const display = formatRevisionDisplayPrompt(
    {sourceTime: '14:16', displayNumber: 2, foreignText: 'Roughly how many units?\nSecond line'},
    '再短一点',
  );
  assert.equal(display, '> 引用 14:16 第 2 句｜Roughly how many units? Second line\n再短一点');

  const parsed = parseRevisionDisplayPrompt(display);
  assert.deepEqual(parsed, {
    sourceTime: '14:16',
    displayNumber: 2,
    foreignText: 'Roughly how many units? Second line',
    request: '再短一点',
  });

  // Plain user message does not parse as revision.
  assert.equal(parseRevisionDisplayPrompt('怎么激活这个客户？'), null);

  const modelPrompt = buildRevisionModelPrompt(
    {
      displayNumber: 2,
      strategy: '轻松口语',
      foreignText: 'Roughly how many units?',
      chineseMeaning: '大概需要多少件？',
    },
    '再短一点',
  );
  assert.ok(modelPrompt.includes('Roughly how many units?'));
  assert.ok(modelPrompt.includes('大概需要多少件？'));
  assert.ok(modelPrompt.includes('再短一点'));
  assert.ok(modelPrompt.includes(VELA_REPLY_CARDS_FENCE));
  assert.ok(ONE_CLICK_DRAFT_DISPLAY_PROMPT.length > 0);
  assert.ok(ONE_CLICK_DRAFT_MODEL_PROMPT.includes(VELA_REPLY_CARDS_FENCE));
});

test('buildChatBotContextSummary injects bounded coordinates, recent 8 messages, safety redline, and card protocol', () => {
  const manyMessages = Array.from({length: 12}, (_, idx) => ({
    direction: (idx % 2 === 0 ? 'in' : 'out') as 'in' | 'out',
    bodyText: `Message #${idx + 1} ${'x'.repeat(220)}`,
    translatedText: idx % 2 === 0 ? `中文译文 #${idx + 1}` : '',
    deletedAt: null,
  }));

  const summary = buildChatBotContextSummary({
    platformLabel: 'WhatsApp',
    thread: {
      id: 'thr-ctx-1',
      peerName: 'Carlos',
      peerPhone: '+63 917 555 0101',
      peerJid: '639175550101@s.whatsapp.net',
      customerId: 'cust-1',
      customer: {id: 'cust-1', name: 'Manila Solar', phone: '+63 917 555 0101', contact: 'Carlos'},
      detectedLang: 'en',
      lastPreview: 'Need 550W panels',
    },
    linkedCustomer: {
      id: 'cust-1',
      name: 'Manila Solar',
      contact: 'Carlos',
      language: 'en',
      currency: 'USD',
    },
    preferredLang: 'en',
    messages: manyMessages,
  });

  assert.ok(summary.includes('threadId=thr-ctx-1'));
  assert.ok(summary.includes('平台=WhatsApp'));
  assert.ok(summary.includes('customerId=cust-1'));
  assert.ok(summary.includes('推荐回复外语=英语(en)'));
  assert.ok(summary.includes('绝不自动向客户发消息'));
  assert.ok(summary.includes(VELA_REPLY_CARDS_FENCE));
  // Earlier messages outside the last 8 window must be omitted.
  assert.equal(summary.includes('Message #1 '), false);
  assert.ok(summary.includes('Message #12'));
  assert.ok(summary.length < 3000, `summary too long: ${summary.length}`);
});
