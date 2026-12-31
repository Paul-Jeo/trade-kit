import assert from 'node:assert/strict';
import test from 'node:test';
import { upgradeCompanyWorkspace } from '../companies.ts';
import { create as createCustomer, pickIntoOrder } from '../customers.ts';
import { createOrder } from '../documents.ts';
import type { Quote } from '../domain.ts';
import { advanceToDeal } from '../orders/stage.ts';
import {
  buildOverviewActionTarget,
  buildOverviewSendAdapterPayload,
  computeOverviewPriorityQueue,
  OVERVIEW_STAGE_STAGNATION_DAYS,
} from '../overview-domain.ts';
import { seed } from '../seed.fixture.ts';

test('computeOverviewPriorityQueue computes layered reply, draft, followup, stalled opportunity, and repurchase items', () => {
  const data = upgradeCompanyWorkspace(seed());
  const companyId = data.companies![0].id;
  const companyName = data.companies![0].name;
  const tpl = data.templates[0];

  const cReply = createCustomer({ name: 'Manila Grid', address: '', contact: '', phone: '', registration: '', email: '', note: '' });
  const cStalled = createCustomer({ name: 'Cebu Solar', address: '', contact: '', phone: '', registration: '', email: '', note: '' });
  const cRepurchase = createCustomer({ name: 'Davao Power', address: '', contact: '', phone: '', registration: '', email: '', note: '' });
  const cArchived = createCustomer({ name: 'Archived Buyer', address: '', contact: '', phone: '', registration: '', email: '', note: '' });
  const cDnc = createCustomer({ name: 'DoNotContact Buyer', address: '', contact: '', phone: '', registration: '', email: '', note: '' });

  let wonOrder: Quote = pickIntoOrder(createOrder(tpl, data, companyId), cRepurchase).order;
  wonOrder.date = '2026-11-01';
  wonOrder = advanceToDeal(wonOrder, [wonOrder.schemes[0].products[0].id]);

  const queue = computeOverviewPriorityQueue({
    now: new Date('2026-12-10T04:00:00.000Z'),
    dayKey: '2026-12-10',
    companyId,
    companyNamesById: { [companyId]: companyName },
    profiles: [
      {
        customerId: cReply.id, name: cReply.name, disabled: false, tier: 'A',
        doNotContact: false, owner: '彭鑫宇', legacySilentActivate: false, stageNeedsConfirm: false, version: 1,
        nextFollowup: '2026-12-08', nextAction: '确认首批柜型报价',
      },
      {
        customerId: cStalled.id, name: cStalled.name, disabled: false, tier: 'B',
        doNotContact: false, owner: '林敏', legacySilentActivate: false, stageNeedsConfirm: false, version: 1,
      },
      {
        customerId: cRepurchase.id, name: cRepurchase.name, disabled: false, tier: 'A',
        doNotContact: false, owner: '彭鑫宇', cycleDays: 30, legacySilentActivate: false, stageNeedsConfirm: false, version: 1,
      },
      {
        customerId: cArchived.id, name: cArchived.name, disabled: false, tier: 'A',
        archivedAt: '2026-11-20T00:00:00.000Z', doNotContact: false, cycleDays: 10,
        legacySilentActivate: false, stageNeedsConfirm: false, version: 1,
      },
      {
        customerId: cDnc.id, name: cDnc.name, disabled: false, tier: 'A',
        doNotContact: true, cycleDays: 10, legacySilentActivate: false, stageNeedsConfirm: false, version: 1,
      },
    ],
    opportunities: [
      {
        id: 'opp-reply', customerId: cReply.id, title: 'Manila 500kW', isPrimary: true,
        stage: 'S3', stageEnteredAt: '2026-12-09T00:00:00.000Z', status: 'open',
        historicalWon: false, lossReasonTagIds: [], linkedOrderIds: [], version: 1,
      },
      {
        id: 'opp-stalled', customerId: cStalled.id, title: 'Cebu 1MW', isPrimary: true,
        stage: 'S4', stageEnteredAt: '2026-12-02T00:00:00.000Z', status: 'open',
        historicalWon: false, lossReasonTagIds: [], linkedOrderIds: [], version: 1,
      },
      {
        id: 'opp-stalled-below', customerId: cStalled.id, title: 'Cebu Fresh S1', isPrimary: false,
        stage: 'S1', stageEnteredAt: '2026-12-06T00:00:00.000Z', status: 'open',
        historicalWon: false, lossReasonTagIds: [], linkedOrderIds: [], version: 1,
      },
      {
        id: 'opp-repurchase-won', customerId: cRepurchase.id, title: 'Davao Q4', isPrimary: true,
        stage: 'S5', stageEnteredAt: '2026-10-20T00:00:00.000Z', status: 'won', wonAt: '2026-11-01T00:00:00.000Z',
        historicalWon: true, lossReasonTagIds: [], linkedOrderIds: [wonOrder.id], version: 1,
      },
      {
        id: 'opp-archived', customerId: cArchived.id, title: 'Archived Deal', isPrimary: true,
        stage: 'S5', stageEnteredAt: '2026-11-01T00:00:00.000Z', status: 'open',
        historicalWon: false, lossReasonTagIds: [], linkedOrderIds: [], version: 1,
      },
    ],
    signalsByCustomer: {
      [cReply.id]: {
        mustReply: true,
        mustReplyThreadCount: 1,
        pendingThreads: [{ platform: 'whatsapp', accountId: 'acc-wa-1', threadId: 'th-wa-1', inboundMessageId: 'msg-1' }],
        lastInboundAt: '2026-12-10T01:00:00.000Z',
        silentDays: 0,
        dueFollowup: true,
      },
      [cStalled.id]: {
        mustReply: false,
        mustReplyThreadCount: 0,
        pendingThreads: [],
        lastInboundAt: '2026-12-03T00:00:00.000Z',
        silentDays: 7,
        dueFollowup: false,
      },
      [cArchived.id]: {
        mustReply: true,
        mustReplyThreadCount: 1,
        pendingThreads: [],
        lastInboundAt: '2026-12-10T00:00:00.000Z',
        silentDays: 0,
        dueFollowup: true,
      },
    },
    latestThreadByCustomer: {
      [cRepurchase.id]: { platform: 'zalo', accountId: 'acc-zalo-1', threadId: 'th-zalo-1', peerJid: 'zalo:99', peerName: 'Davao Buyer' },
    },
    orders: [wonOrder],
    pendingDrafts: [
      {
        draftId: 'draft-1',
        draftVersion: 2,
        botId: 'bot-1',
        accountId: 'acc-meta-1',
        threadId: 'th-meta-1',
        customerId: cStalled.id,
        platform: 'meta',
        peerJid: 'meta:555',
        peerName: 'Cebu Buyer',
        draftText: 'Hi, attached please find our updated catalog and spec sheet.',
        zhReference: '附上最新产品图册和规格参数表，请查收。',
        language: 'en',
        status: 'needs_review',
        scheduledSendAt: '2026-12-10T03:30:00.000Z',
        companyId,
        attachmentAssetIds: ['kb-asset-1', 'a'.repeat(64), 'kb-asset-1'],
        attachments: [
          {
            assetId: 'kb-asset-1',
            assetHash: 'b'.repeat(64),
            title: 'JA 715W 产品图',
            filename: 'ja-715w.png',
            previewUrl: `/api/assets/${'b'.repeat(64)}/preview`,
            sendPolicy: 'allow',
          },
          {
            assetId: 'a'.repeat(64),
            assetHash: 'a'.repeat(64),
            title: '装箱实拍',
            filename: 'loading.jpg',
            previewUrl: `/api/assets/${'a'.repeat(64)}/preview`,
            sendPolicy: 'allow',
          },
        ],
      },
    ],
  });

  assert.equal(queue.dayKey, '2026-12-10');
  assert.deepEqual(queue.counts, {
    all: 5,
    reply: 1,
    pending_draft: 1,
    followup: 1,
    stalled_opportunity: 1,
    repurchase: 1,
  });
  // Strict priority layering: reply (10) -> pending_draft (15) -> followup (20) -> stalled_opportunity (31) -> repurchase (41)
  assert.deepEqual(
    queue.items.map(i => i.kind),
    ['reply', 'pending_draft', 'followup', 'stalled_opportunity', 'repurchase'],
  );

  // Archived & doNotContact customers are strictly excluded
  assert.equal(queue.items.some(i => i.customerId === cArchived.id || i.customerId === cDnc.id), false);

  // Verify stalled opportunity threshold math (S4 = 5 days, entered 8 days ago -> triggered; S1 = 7 days, entered 4 days ago -> skipped)
  const stalled = queue.items.find(i => i.kind === 'stalled_opportunity')!;
  assert.equal(stalled.opportunityId, 'opp-stalled');
  assert.equal(stalled.stalledDays, 8);
  assert.match(stalled.reason, new RegExp(`8 天.*${OVERVIEW_STAGE_STAGNATION_DAYS.S4} 天`));

  // Verify repurchase radar math (39 days since 2026-11-01 vs 30 cycleDays -> 9 days overdue)
  const repurchase = queue.items.find(i => i.kind === 'repurchase')!;
  assert.equal(repurchase.cycleDays, 30);
  assert.equal(repurchase.daysSinceLastOrder, 39);
  assert.match(repurchase.reason, /39 天.*30 天.*9 天/);
  const repurchaseTarget = buildOverviewActionTarget(repurchase);
  assert.equal(repurchaseTarget.href, '/chat?platform=zalo&thread=th-zalo-1');

  // Verify pending draft attachmentAssetIds dedupe & passthrough into sendAdapter and target URL
  const draft = queue.items.find(i => i.kind === 'pending_draft')!;
  assert.deepEqual(draft.attachmentAssetIds, ['kb-asset-1', 'a'.repeat(64)]);
  assert.equal(draft.attachments?.length, 2);
  assert.deepEqual(draft.sendAdapter?.attachmentAssetIds, ['kb-asset-1', 'a'.repeat(64)]);
  assert.equal(draft.sendAdapter?.platform, 'meta');
  const draftTarget = buildOverviewActionTarget(draft);
  assert.equal(draftTarget.targetKind, 'draft');
  assert.match(draftTarget.href, /^\/bots\?bot=bot-1&item=silent_outbox%3Adraft-1&attachmentAssetIds=/);
  assert.deepEqual(draftTarget.sendAdapter.attachmentAssetIds, ['kb-asset-1', 'a'.repeat(64)]);
});

test('computeOverviewPriorityQueue stays strictly honest when empty or below thresholds', () => {
  const queue = computeOverviewPriorityQueue({
    now: new Date('2026-12-10T04:00:00.000Z'),
    dayKey: '2026-12-10',
    profiles: [
      {
        customerId: 'c-fresh', name: 'Fresh Buyer', disabled: false, tier: 'B',
        doNotContact: false, cycleDays: 30, legacySilentActivate: false, stageNeedsConfirm: false, version: 1,
      },
    ],
    opportunities: [
      {
        id: 'opp-fresh', customerId: 'c-fresh', title: 'Fresh Deal', isPrimary: true,
        stage: 'S5', stageEnteredAt: '2026-12-08T05:00:00.000Z', status: 'open', // 1 day < 3-day threshold
        historicalWon: false, lossReasonTagIds: [], linkedOrderIds: [], version: 1,
      },
      {
        id: 'opp-recent-won', customerId: 'c-fresh', title: 'Recent Won', isPrimary: false,
        stage: 'S5', stageEnteredAt: '2026-11-20T00:00:00.000Z', status: 'won', wonAt: '2026-11-20T00:00:00.000Z', // 20 days < 30 cycleDays
        historicalWon: true, lossReasonTagIds: [], linkedOrderIds: [], version: 1,
      },
    ],
    signalsByCustomer: {},
    orders: [],
    pendingDrafts: [],
  });

  assert.deepEqual(queue.items, []);
  assert.deepEqual(queue.counts, {
    all: 0,
    reply: 0,
    followup: 0,
    stalled_opportunity: 0,
    repurchase: 0,
    pending_draft: 0,
  });
});

test('buildOverviewSendAdapterPayload preserves attachmentAssetIds for direct follow-up items too', () => {
  const payload = buildOverviewSendAdapterPayload({
    kind: 'followup',
    customerId: 'c-1',
    platform: 'whatsapp',
    accountId: 'acc-1',
    threadId: 'th-1',
    attachmentAssetIds: ['asset-1', ' asset-2 ', 'asset-1'],
    attachments: [
      { assetId: 'asset-1', title: '产品手册', filename: 'brochure.png', previewUrl: '/api/assets/abc/preview' },
    ],
  });
  assert.equal(payload.sourceKind, 'direct_followup');
  assert.deepEqual(payload.attachmentAssetIds, ['asset-1', 'asset-2']);
  assert.equal(payload.attachments.length, 1);
  assert.equal(payload.platform, 'whatsapp');
});

test('dispatchOverviewActionJump and dispatchOverviewChatJump hand off attachmentAssetIds cleanly', async () => {
  const {
    clearLastOverviewSendAdapter,
    dispatchOverviewActionJump,
    dispatchOverviewChatJump,
    readLastOverviewSendAdapter,
  } = await import('./priority-send-adapter.ts');

  clearLastOverviewSendAdapter();
  const action = {
    id: 'draft:d-9',
    kind: 'pending_draft' as const,
    priority: 15,
    reason: '待审主动草稿已就绪 · Zalo · 附带 2 项素材',
    nextAction: '附上组件实拍图',
    customerId: 'c-9',
    customerName: 'Saigon Solar',
    platform: 'zalo' as const,
    accountId: 'acc-z',
    threadId: 'th-z',
    draftId: 'd-9',
    draftVersion: 4,
    draftBotId: 'bot-z',
    draftText: 'Please review the attached photos.',
    zhReference: '附上组件实拍图',
    language: 'en',
    attachmentAssetIds: ['kb-1', 'kb-2'],
    attachments: [
      { assetId: 'kb-1', title: '组件图', filename: 'panel.png', previewUrl: '/api/assets/111/preview' },
      { assetId: 'kb-2', title: '装箱图', filename: 'pack.png', previewUrl: '/api/assets/222/preview' },
    ],
  };

  const jump = dispatchOverviewActionJump(action);
  assert.equal(jump.target.href, '/bots?bot=bot-z&item=silent_outbox%3Ad-9&attachmentAssetIds=kb-1%2Ckb-2');
  assert.deepEqual(jump.state.overviewSendAdapter.attachmentAssetIds, ['kb-1', 'kb-2']);
  assert.deepEqual(readLastOverviewSendAdapter()?.attachmentAssetIds, ['kb-1', 'kb-2']);

  const chatJump = dispatchOverviewChatJump(action);
  assert.equal(chatJump.href, '/chat?platform=zalo&thread=th-z&attachmentAssetIds=kb-1%2Ckb-2');
  assert.equal(chatJump.state.overviewSendAdapter.platform, 'zalo');
  assert.deepEqual(chatJump.state.overviewSendAdapter.attachmentAssetIds, ['kb-1', 'kb-2']);
  clearLastOverviewSendAdapter();
});

test('reorder radar ignores unclosed quote-stage orders and strictly requires a won deal or deal/shipping order', () => {
  const data = upgradeCompanyWorkspace(seed());
  const companyId = data.companies![0].id;
  const tpl = data.templates[0];
  const quoteOnlyCustomer = createCustomer({
    name: 'Quote Only Prospect', address: '', contact: '', phone: '', registration: '', email: '', note: '',
  });
  const quoteOrder: Quote = pickIntoOrder(createOrder(tpl, data, companyId), quoteOnlyCustomer).order;
  quoteOrder.date = '2026-10-01'; // 70 days ago, still in quote stage!

  const queue = computeOverviewPriorityQueue({
    now: new Date('2026-12-10T04:00:00.000Z'),
    dayKey: '2026-12-10',
    companyId,
    profiles: [
      {
        customerId: quoteOnlyCustomer.id,
        name: quoteOnlyCustomer.name,
        disabled: false,
        tier: 'A',
        doNotContact: false,
        cycleDays: 30,
        legacySilentActivate: false,
        stageNeedsConfirm: false,
        version: 1,
      },
    ],
    opportunities: [
      {
        id: 'opp-quote-only',
        customerId: quoteOnlyCustomer.id,
        title: 'Unclosed Quote',
        isPrimary: true,
        stage: 'S3',
        stageEnteredAt: '2026-12-09T00:00:00.000Z',
        status: 'open',
        historicalWon: false,
        lossReasonTagIds: [],
        linkedOrderIds: [quoteOrder.id],
        version: 1,
      },
    ],
    signalsByCustomer: {},
    orders: [quoteOrder],
    pendingDrafts: [],
  });

  assert.equal(queue.items.some(i => i.kind === 'repurchase'), false);
  assert.deepEqual(queue.items, []);
});

test('sendPolicy forbidden attachments fail closed and never enter sendAdapter or jump URLs', () => {
  const allowedHash = 'c'.repeat(64);
  const forbiddenHash = 'd'.repeat(64);
  const queue = computeOverviewPriorityQueue({
    now: new Date('2026-12-10T04:00:00.000Z'),
    dayKey: '2026-12-10',
    companyId: 'co-1',
    profiles: [
      {
        customerId: 'c-draft',
        name: 'Forbidden Guard Buyer',
        disabled: false,
        tier: 'B',
        doNotContact: false,
        legacySilentActivate: false,
        stageNeedsConfirm: false,
        version: 1,
      },
    ],
    opportunities: [],
    signalsByCustomer: {},
    pendingDrafts: [
      {
        draftId: 'draft-guard',
        draftVersion: 1,
        botId: 'bot-1',
        accountId: 'acc-1',
        threadId: 'th-1',
        customerId: 'c-draft',
        platform: 'whatsapp',
        peerJid: 'wa:1',
        peerName: 'Buyer',
        draftText: 'Hello',
        zhReference: '核对附件',
        language: 'en',
        status: 'needs_review',
        scheduledSendAt: '2026-12-10T03:00:00.000Z',
        companyId: 'co-1',
        attachmentAssetIds: ['kb-allow', 'kb-forbidden', forbiddenHash],
        attachments: [
          { assetId: 'kb-allow', assetHash: allowedHash, title: '对外图册', filename: 'public.png', previewUrl: `/api/assets/${allowedHash}/preview`, sendPolicy: 'allow' },
          { assetId: 'kb-forbidden', assetHash: forbiddenHash, title: '内部底价表', filename: 'internal-cost.png', previewUrl: `/api/assets/${forbiddenHash}/preview`, sendPolicy: 'forbidden' },
        ],
      },
    ],
  });

  const draft = queue.items.find(i => i.kind === 'pending_draft')!;
  assert.deepEqual(draft.attachmentAssetIds, ['kb-allow']);
  assert.equal(draft.attachments?.length, 1);
  assert.equal(draft.blockedAttachmentCount, 2);
  assert.deepEqual(draft.sendAdapter?.attachmentAssetIds, ['kb-allow']);
  assert.equal(draft.sendAdapter?.blockedAttachmentCount, 2);
  assert.match(draft.reason, /已拦截 2 项禁发素材/);

  const target = buildOverviewActionTarget(draft);
  assert.equal(target.href, '/bots?bot=bot-1&item=silent_outbox%3Adraft-guard&attachmentAssetIds=kb-allow');
  assert.doesNotMatch(target.href, /kb-forbidden/);
  assert.doesNotMatch(target.href, new RegExp(forbiddenHash));

  // Direct buildOverviewSendAdapterPayload call also fails closed even when caller passes forbidden entries
  const directPayload = buildOverviewSendAdapterPayload({
    kind: 'pending_draft',
    customerId: 'c-draft',
    draftId: 'draft-guard',
    attachmentAssetIds: ['kb-forbidden'],
    attachments: [
      { assetId: 'kb-forbidden', title: '内部底价表', filename: 'cost.png', sendPolicy: 'forbidden' },
    ],
  });
  assert.deepEqual(directPayload.attachmentAssetIds, []);
  assert.deepEqual(directPayload.attachments, []);
  assert.equal(directPayload.blockedAttachmentCount, 1);
});
