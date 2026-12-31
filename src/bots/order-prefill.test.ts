import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {
  idleBotDesktopStatus,
  idleBotSchedulerStatus,
  type BotDesktopBridge,
} from '../bot-desktop-bridge.ts';
import type {BotOrderPrefillItem, BotOrderPrefillProposal} from '../bot-types.ts';
import {newCompany, saveCompany, upgradeCompanyWorkspace} from '../companies.ts';
import {copyCompanyTemplate} from '../company-templates.ts';
import {create as createCustomer} from '../customers.ts';
import {createOrder, documentView, orderDocumentTypes} from '../documents.ts';
import {initialWorkspace, totals, type Data} from '../domain.ts';
import {
  createBotDesktopClient,
  type BotWindowLike,
} from '../shared/bot-desktop-client.ts';
import {
  BotsRequestError,
  applyOrderPrefillWorkspace,
  fetchBotPrefill,
  fetchBotPrefills,
  fetchBotSilentFollowups,
  fetchLatestWorkspaceState,
  generateBotOperationId,
  type BotsFetchLike,
} from '../shared/bots-client.ts';
import {
  availablePrefillTemplates,
  buildOrderFromPrefill,
  formatPrefillRemainingTtl,
  prependPrefillOrder,
  resolveExistingPrefillOrderId,
} from './order-prefill-builder.ts';

function makeWorkspaceFixture(): {
  data: Data;
  companyId: string;
  defaultTemplateId: string;
  secondTemplateId: string;
  disabledTemplateId: string;
  otherCompanyTemplateId: string;
  customerId: string;
  disabledCustomerId: string;
  historicalOrderId: string;
} {
  let data = saveCompany(upgradeCompanyWorkspace(initialWorkspace()), {
    ...newCompany(), id: 'company-main', name: '示例贸易有限公司',
  });
  const dongming = data.companies!.find(c => c.id === 'company-main')!;
  dongming.registration = '91130582MA07TEST01';
  dongming.banks = [
    {
      id: 'bank-usd',
      name: '美元收款账户',
      beneficiary: 'SAMPLE TRADING CO., LTD.',
      account: '6222-8888-0001',
      bank: 'BANK OF CHINA',
      swift: 'BKCHCNBJ',
      bankAddress: 'SHENZHEN, CHINA',
      disabled: false,
    },
  ];
  const defaultTemplate = data.companyTemplates!.find(t => t.id === dongming.defaultTemplateId)!;
  defaultTemplate.bankId = 'bank-usd';
  defaultTemplate.contract = {
    place: {zh: '中国深圳', vi: 'Tham Quyen, Trung Quoc'},
    latePolicy: {zh: '逾期按日千分之一计息', vi: 'Cham tre tinh lai 0.1%/ngay'},
    law: {zh: '适用中华人民共和国法律', vi: 'Ap dung phap luat Trung Quoc'},
    forum: {zh: '中国国际经济贸易仲裁委员会', vi: 'CIETAC'},
    prepayment: '30',
    inspectionDays: '7',
  };

  const secondTemplate = copyCompanyTemplate(defaultTemplate, dongming.id, '大客户报价版');
  const disabledTemplate = {
    ...copyCompanyTemplate(defaultTemplate, dongming.id, '已停用旧模板'),
    disabled: true,
  };
  const otherCompany = {
    ...structuredClone(dongming),
    id: 'company-other',
    name: '另一家子公司',
    defaultTemplateId: 'tpl-other',
  };
  const otherCompanyTemplate = {
    ...copyCompanyTemplate(defaultTemplate, otherCompany.id, '子公司模板'),
    id: 'tpl-other',
  };

  data = {
    ...data,
    companies: [...data.companies!, otherCompany],
    companyTemplates: [
      ...data.companyTemplates!,
      secondTemplate,
      disabledTemplate,
      otherCompanyTemplate,
    ],
  };

  const activeCustomer = createCustomer({
    name: '越南光辉新能源有限公司',
    address: '胡志明市第七郡 188 号',
    contact: 'Nguyen Van A',
    phone: '+84 901234567',
    registration: 'VN-TAX-8899',
    email: 'buyer@guanghui.vn',
    note: '',
    currency: 'CNY',
    language: 'vi',
  });
  const disabledCustomer = {
    ...createCustomer({
      name: '已停用客户有限公司',
      address: '河内市',
      contact: 'Tran B',
      phone: '+84 909999999',
      registration: '',
      email: '',
      note: '',
    }),
    disabled: true,
  };

  // Add an existing historical order to verify immutability.
  const baseTemplate = data.templates.find(t => t.status === 'published')!;
  const historicalOrder = createOrder(baseTemplate, data, dongming.id, defaultTemplate.id);
  historicalOrder.id = 'order-history-001';
  historicalOrder.customer = '历史老客户';
  historicalOrder.schemes[0].products[0].name = '历史透明玻璃瓶';
  historicalOrder.schemes[0].products[0].quantity = '100';
  historicalOrder.schemes[0].products[0].price = '2.50';

  data = {
    ...data,
    customers: [activeCustomer, disabledCustomer],
    quotes: [historicalOrder],
  };

  return {
    data,
    companyId: dongming.id,
    defaultTemplateId: defaultTemplate.id,
    secondTemplateId: secondTemplate.id,
    disabledTemplateId: disabledTemplate.id,
    otherCompanyTemplateId: otherCompanyTemplate.id,
    customerId: activeCustomer.id,
    disabledCustomerId: disabledCustomer.id,
    historicalOrderId: historicalOrder.id,
  };
}

function makeItem(overrides?: Partial<BotOrderPrefillItem>): BotOrderPrefillItem {
  return {
    id: 'item-1',
    productRef: 'prod-1',
    skuOrModel: 'WB-500',
    name: '透明玻璃水瓶',
    spec: '500ml 含银色铝盖',
    quantity: '100',
    unit: '只',
    unitPrice: '10',
    quoteOnly: true,
    priceConflict: null,
    quote: 'We need 100 pcs WB-500 at 10 USD each.',
    evidenceRefs: [],
    ...overrides,
  };
}

function makeProposal(overrides?: Partial<BotOrderPrefillProposal>): BotOrderPrefillProposal {
  const futureIso = new Date(Date.now() + 20 * 3600 * 1000).toISOString();
  return {
    runId: 'run-prefill-001',
    state: 'completed',
    companyId: 'company-main',
    customerId: '',
    customerName: '越南光辉新能源有限公司',
    accountId: 'acc-1',
    platform: 'whatsapp',
    threadId: 'thread-1',
    peerName: 'Nguyen Van A',
    reservedQuoteId: 'quote-reserved-001',
    appliedQuoteId: null,
    appliedAt: null,
    expiresAt: futureIso,
    expired: false,
    sourceDigest: 'sha256-test',
    sourceLabel: '本机提交，待核对',
    terminalReason: '',
    createdAt: '2026-12-19T10:00:00.000Z',
    updatedAt: '2026-12-19T10:01:00.000Z',
    payload: {
      currency: 'USD',
      currencyConflict: null,
      incoterm: 'CIF Ho Chi Minh',
      payment: 'T/T 30% deposit, 70% before shipment',
      leadTime: '15 days after deposit',
      freight: '',
      discount: '',
      items: [
        makeItem({id: 'item-1', name: '透明玻璃水瓶', quantity: '100', unit: '只', unitPrice: '10'}),
        makeItem({id: 'item-2', name: '磨砂玻璃罐', skuOrModel: 'MJ-300', quantity: '50', unit: '只', unitPrice: '20'}),
      ],
      missingInfo: [],
      notes: '',
      uncoveredScope: [],
    },
    ...overrides,
  };
}

test('default prefill includes all items across all five documents', () => {
  const fx = makeWorkspaceFixture();
  const proposal = makeProposal({customerId: fx.customerId});

  const result = buildOrderFromPrefill({
    proposal,
    workspaceData: fx.data,
    companyId: fx.companyId,
    templateId: fx.defaultTemplateId,
  });

  assert.equal(result.ok, true);
  assert.ok(result.order);
  assert.equal(result.order.id, proposal.reservedQuoteId);
  assert.equal(result.confirmedCount, 2);
  assert.equal(result.quoteOnlyCount, 0);
  assert.ok(result.order.schemes[0].products.every(p => p.quoteOnly === false));
  assert.equal(orderDocumentTypes(result.order).length, 5);
  assert.equal(result.proformaTotals?.total, '2,000.00');
  assert.equal(result.quotationTotals?.total, '2,000.00');
  assert.equal(result.quotationTotals?.invalid, false);
  assert.equal(documentView(result.order, 'proforma').schemes[0].products.length, 2);
  // Unknown freight/discount stay empty (never fabricated).
  assert.equal(result.order.schemes[0].freight, '');
  assert.equal(result.order.schemes[0].discount, '');
  assert.ok(result.unconfirmedFields.some(line => line.includes('运费')));
  assert.ok(result.unconfirmedFields.some(line => line.includes('折扣')));
});

test('mixed confirmed deal rows compute exact quotation and PI totals with discount and freight applied once', () => {
  const fx = makeWorkspaceFixture();
  const baseProposal = makeProposal({customerId: fx.customerId});
  const proposal: BotOrderPrefillProposal = {
    ...baseProposal,
    payload: {
      ...baseProposal.payload!,
      discount: '50',
      freight: '120',
      items: [
        makeItem({id: 'deal-row', name: '确认成交款', quantity: '100', unit: '只', unitPrice: '10'}), // 1000
        makeItem({id: 'quote-only-row', name: '仅询价款', quantity: '50', unit: '只', unitPrice: '20'}), // 1000
      ],
    },
  };

  const result = buildOrderFromPrefill({
    proposal,
    workspaceData: fx.data,
    companyId: fx.companyId,
    templateId: fx.defaultTemplateId,
    confirmedItemIds: ['deal-row'],
  });

  assert.equal(result.ok, true);
  assert.ok(result.order);
  assert.equal(result.confirmedCount, 1);
  assert.equal(result.quoteOnlyCount, 1);
  assert.equal(result.order.schemes[0].products[0].quoteOnly, false);
  assert.equal(result.order.schemes[0].products[1].quoteOnly, true);

  // Quotation includes both rows: 1000 + 1000 - 50 + 120 = 2070.00
  const qView = documentView(result.order, 'quotation');
  const qCalc = totals(qView.schemes[0], 'USD');
  assert.equal(qCalc.subtotal.toFixed(2), '2000.00');
  assert.equal(qCalc.discount.toFixed(2), '50.00');
  assert.equal(qCalc.freight.toFixed(2), '120.00');
  assert.equal(qCalc.total.toFixed(2), '2070.00');
  assert.equal(result.quotationTotals?.total, '2,070.00');

  // Proforma includes ONLY confirmed deal-row: 1000 - 50 + 120 = 1070.00 (discount & freight once!)
  const piView = documentView(result.order, 'proforma');
  assert.equal(piView.schemes[0].products.length, 1);
  assert.equal(piView.schemes[0].products[0].name, '确认成交款');
  const piCalc = totals(piView.schemes[0], 'USD');
  assert.equal(piCalc.subtotal.toFixed(2), '1000.00');
  assert.equal(piCalc.discount.toFixed(2), '50.00');
  assert.equal(piCalc.freight.toFixed(2), '120.00');
  assert.equal(piCalc.total.toFixed(2), '1070.00');
  assert.equal(result.proformaTotals?.total, '1,070.00');
  assert.equal(result.canFormalExport, true);
});

test('currency conflict, unsupported currency, disabled template, wrong company template, and disabled customer block apply', () => {
  const fx = makeWorkspaceFixture();

  // 1. Currency conflict
  const conflictProposal = makeProposal({customerId: fx.customerId});
  conflictProposal.payload!.currencyConflict = '同时出现 USD 与 CNY 报价';
  const conflictRes = buildOrderFromPrefill({
    proposal: conflictProposal,
    workspaceData: fx.data,
    companyId: fx.companyId,
    templateId: fx.defaultTemplateId,
  });
  assert.equal(conflictRes.ok, false);
  assert.equal(conflictRes.blockCode, 'currency_conflict');
  assert.equal(conflictRes.order, null);

  // 2. Unsupported currency (KWD is unsupported; newly added currencies like JPY/AED succeed)
  const badCurrencyProposal = makeProposal({customerId: fx.customerId});
  badCurrencyProposal.payload!.currency = 'KWD';
  const badCurrencyRes = buildOrderFromPrefill({
    proposal: badCurrencyProposal,
    workspaceData: fx.data,
    companyId: fx.companyId,
    templateId: fx.defaultTemplateId,
  });
  assert.equal(badCurrencyRes.ok, false);
  assert.equal(badCurrencyRes.blockCode, 'unsupported_currency');

  for (const supportedCode of ['JPY', 'AED'] as const) {
    const okProposal = makeProposal({customerId: fx.customerId});
    okProposal.payload!.currency = supportedCode;
    const okRes = buildOrderFromPrefill({
      proposal: okProposal,
      workspaceData: fx.data,
      companyId: fx.companyId,
      templateId: fx.defaultTemplateId,
    });
    assert.equal(okRes.ok, true, `${supportedCode} should be supported`);
    assert.equal(okRes.order?.currency, supportedCode);
  }

  // 3. Disabled template
  const validProposal = makeProposal({customerId: fx.customerId});
  const disabledTplRes = buildOrderFromPrefill({
    proposal: validProposal,
    workspaceData: fx.data,
    companyId: fx.companyId,
    templateId: fx.disabledTemplateId,
  });
  assert.equal(disabledTplRes.ok, false);
  assert.equal(disabledTplRes.blockCode, 'template_unavailable');

  // 4. Template belonging to another company (must never silently fall back)
  const crossCompanyTplRes = buildOrderFromPrefill({
    proposal: validProposal,
    workspaceData: fx.data,
    companyId: fx.companyId,
    templateId: fx.otherCompanyTemplateId,
  });
  assert.equal(crossCompanyTplRes.ok, false);
  assert.equal(crossCompanyTplRes.blockCode, 'template_unavailable');

  // 5. Member choosing non-default template is blocked (matches server checkNewOrderAppearance)
  const memberNonDefaultRes = buildOrderFromPrefill({
    proposal: validProposal,
    workspaceData: fx.data,
    companyId: fx.companyId,
    templateId: fx.secondTemplateId,
    role: 'member',
  });
  assert.equal(memberNonDefaultRes.ok, false);
  assert.equal(memberNonDefaultRes.blockCode, 'template_unavailable');
  assert.equal(availablePrefillTemplates(fx.data, fx.companyId, 'member').length, 1);
  assert.equal(availablePrefillTemplates(fx.data, fx.companyId, 'admin').length, 2);

  // 6. Disabled customer
  const disabledCustomerProposal = makeProposal({customerId: fx.disabledCustomerId});
  const disabledCustomerRes = buildOrderFromPrefill({
    proposal: disabledCustomerProposal,
    workspaceData: fx.data,
    companyId: fx.companyId,
    templateId: fx.defaultTemplateId,
  });
  assert.equal(disabledCustomerRes.ok, false);
  assert.equal(disabledCustomerRes.blockCode, 'customer_unavailable');

  // 7. Expired proposal
  const expiredProposal = makeProposal({customerId: fx.customerId, expired: true});
  const expiredRes = buildOrderFromPrefill({
    proposal: expiredProposal,
    workspaceData: fx.data,
    companyId: fx.companyId,
    templateId: fx.defaultTemplateId,
  });
  assert.equal(expiredRes.ok, false);
  assert.equal(expiredRes.blockCode, 'proposal_expired');
});

test('missing price, quantity, or unit produces editable draft with issues and never marks formal export ready', () => {
  const fx = makeWorkspaceFixture();
  const proposal = makeProposal({customerId: fx.customerId});
  proposal.payload!.items = [
    makeItem({
      id: 'incomplete-1',
      name: '定制玻璃罐',
      quantity: '',
      unit: '',
      unitPrice: '',
      priceConflict: '报价曾提 1.2 USD 与 1.35 USD',
    }),
  ];
  proposal.payload!.missingInfo = ['未明确最终数量与单价'];

  const res = buildOrderFromPrefill({
    proposal,
    workspaceData: fx.data,
    companyId: fx.companyId,
    templateId: fx.defaultTemplateId,
  });

  assert.equal(res.ok, true);
  assert.ok(res.order);
  assert.equal(res.canFormalExport, false);
  assert.equal(res.quotationTotals?.invalid, true);
  // Missing unit must stay empty rather than silently defaulting to '瓶'.
  assert.equal(res.order.schemes[0].products[0].unit, '');
  assert.ok(res.quotationIssues.some(i => i.field === 'price'));
  assert.ok(res.quotationIssues.some(i => i.field === 'quantity'));
  assert.ok(res.quotationIssues.some(i => i.field === 'unit'));
  assert.ok(res.documentIssues.length >= 3);
  assert.deepEqual(res.missingItems, ['未明确最终数量与单价']);
  assert.equal(res.priceConflicts.length, 1);
});

test('preserves seller, bank account, contract defaults, knownVi snapshot, and keeps historical orders untouched', () => {
  const fx = makeWorkspaceFixture();
  const historicalBefore = JSON.stringify(fx.data.quotes[0]);
  const workspaceBefore = JSON.stringify(fx.data);

  const proposal = makeProposal({customerId: fx.customerId});
  const res = buildOrderFromPrefill({
    proposal,
    workspaceData: fx.data,
    companyId: fx.companyId,
    templateId: fx.defaultTemplateId,
  });

  assert.equal(res.ok, true);
  assert.ok(res.order);
  // Seller & bank account from company profile / template preserved verbatim.
  assert.equal(res.order.doc?.seller, 'company-main');
  assert.equal(res.order.doc?.sellerRegistration, '91130582MA07TEST01');
  assert.equal(res.order.doc?.bank?.account, '6222-8888-0001');
  assert.equal(res.order.doc?.bank?.swift, 'BKCHCNBJ');
  // Customer picked into order without clobbering proposal currency (customer currency was CNY, proposal is USD).
  assert.equal(res.order.customer, '越南光辉新能源有限公司');
  assert.equal(res.order.doc?.customerPick?.customerId, fx.customerId);
  assert.equal(res.order.currency, 'USD');
  // Contract defaults and fixed Vietnamese snapshot preserved.
  assert.equal(res.order.doc?.place, '中国深圳');
  assert.equal(res.order.doc?.prepayment, '30');
  assert.equal(res.order.doc?.inspectionDays, '7');
  assert.ok(
    res.order.doc?.knownVi?.some(
      pair => pair.zh === '中国深圳' && pair.vi === 'Tham Quyen, Trung Quoc',
    ),
  );
  // Seal/stamp is never forced on by prefill.
  assert.equal(res.order.doc?.stamp, undefined);

  // Input workspaceData and historical order remain byte-for-byte unmutated.
  assert.equal(JSON.stringify(fx.data), workspaceBefore);
  const nextData = prependPrefillOrder(fx.data, res.order);
  assert.equal(nextData.quotes.length, 2);
  assert.equal(nextData.quotes[0].id, proposal.reservedQuoteId);
  assert.equal(JSON.stringify(nextData.quotes[1]), historicalBefore);
  // Idempotent if called again with same order ID.
  assert.equal(prependPrefillOrder(nextData, res.order), nextData);
});

test('reuses existing reservedQuoteId or appliedQuoteId order without creating duplicates', () => {
  const fx = makeWorkspaceFixture();

  // Case A: proposal already has appliedQuoteId
  const appliedProposal = makeProposal({
    customerId: fx.customerId,
    appliedQuoteId: 'order-existing-abc',
  });
  assert.equal(resolveExistingPrefillOrderId(fx.data, appliedProposal), 'order-existing-abc');
  const appliedRes = buildOrderFromPrefill({
    proposal: appliedProposal,
    workspaceData: fx.data,
    companyId: fx.companyId,
    templateId: fx.defaultTemplateId,
  });
  assert.equal(appliedRes.ok, false);
  assert.equal(appliedRes.blockCode, 'already_applied');
  assert.equal(appliedRes.existingOrderId, 'order-existing-abc');

  // Case B: local workspaceData.quotes already contains reservedQuoteId
  const reservedMatchProposal = makeProposal({
    customerId: fx.customerId,
    reservedQuoteId: fx.historicalOrderId,
    appliedQuoteId: null,
  });
  assert.equal(resolveExistingPrefillOrderId(fx.data, reservedMatchProposal), fx.historicalOrderId);
  const dupRes = buildOrderFromPrefill({
    proposal: reservedMatchProposal,
    workspaceData: fx.data,
    companyId: fx.companyId,
    templateId: fx.defaultTemplateId,
  });
  assert.equal(dupRes.ok, false);
  assert.equal(dupRes.blockCode, 'already_applied');
  assert.equal(dupRes.existingOrderId, fx.historicalOrderId);
});

test('bots-client handles prefill endpoints, silent followups, latest state, and 409 appliedQuoteId vs version conflict', async () => {
  const fx = makeWorkspaceFixture();
  const proposal = makeProposal({customerId: fx.customerId});

  // 1. GET /api/bots/prefills, /api/bots/prefills/:runId, /api/bots/silent-followups, /api/state
  const calls: {url: string; method: string; body?: string}[] = [];
  const mockFetch: BotsFetchLike = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({url, method, body: typeof init?.body === 'string' ? init.body : undefined});
    if (url === '/api/bots/prefills') {
      return new Response(JSON.stringify({proposals: [proposal]}), {status: 200});
    }
    if (url === `/api/bots/prefills/${proposal.runId}`) {
      return new Response(JSON.stringify({proposal}), {status: 200});
    }
    if (url === '/api/bots/silent-followups') {
      return new Response(
        JSON.stringify({
          dayKey: '2026-12-19',
          hints: [
            {
              id: 'silent:cus-1:2026-12-19',
              dayKey: '2026-12-19',
              customerId: fx.customerId,
              customerName: '越南光辉新能源有限公司',
              tier: 'A',
              silentDays: 9,
              dueFollowup: true,
              nextFollowup: '2026-12-19',
              nextAction: '确认样品到货情况',
              reason: '已沉默 9 天且今日到期跟进',
              threadId: 'thread-1',
              accountId: 'acc-1',
              platform: 'whatsapp',
            },
          ],
        }),
        {status: 200},
      );
    }
    if (url === '/api/state' && method === 'GET') {
      return new Response(JSON.stringify({revision: 7, data: fx.data}), {status: 200});
    }
    if (url === '/api/state' && method === 'PUT') {
      return new Response(JSON.stringify({revision: 8, data: fx.data}), {status: 200});
    }
    return new Response(JSON.stringify({error: 'not found'}), {status: 404});
  };

  const list = await fetchBotPrefills(undefined, mockFetch);
  assert.equal(list.proposals.length, 1);
  const single = await fetchBotPrefill(proposal.runId, undefined, mockFetch);
  assert.equal(single.runId, proposal.runId);
  const silent = await fetchBotSilentFollowups(undefined, mockFetch);
  assert.equal(silent.hints.length, 1);
  const latest = await fetchLatestWorkspaceState(undefined, mockFetch);
  assert.equal(latest.revision, 7);

  const saved = await applyOrderPrefillWorkspace(
    {baseRevision: 7, data: fx.data, prefillRunId: proposal.runId},
    undefined,
    mockFetch,
  );
  assert.equal(saved.revision, 8);
  const putCall = calls.find(c => c.url === '/api/state' && c.method === 'PUT');
  assert.ok(putCall?.body);
  assert.equal(JSON.parse(putCall.body).prefillRunId, proposal.runId);

  // 2. 409 with appliedQuoteId (already created on another device)
  const conflictAppliedFetch: BotsFetchLike = async () =>
    new Response(
      JSON.stringify({
        error: '该单证预填已生成订单',
        appliedQuoteId: 'quote-from-device-b',
        revision: 9,
      }),
      {status: 409},
    );
  await assert.rejects(
    () =>
      applyOrderPrefillWorkspace(
        {baseRevision: 7, data: fx.data, prefillRunId: proposal.runId},
        undefined,
        conflictAppliedFetch,
      ),
    err => {
      assert.ok(err instanceof BotsRequestError);
      assert.equal(err.status, 409);
      assert.equal(err.appliedQuoteId, 'quote-from-device-b');
      assert.equal(err.revision, 9);
      return true;
    },
  );

  // 3. 409 ordinary version conflict (no appliedQuoteId -> preserve draft and retry after refresh)
  const conflictVersionFetch: BotsFetchLike = async () =>
    new Response(
      JSON.stringify({
        error: '工作区已有更新版本',
        revision: 10,
      }),
      {status: 409},
    );
  await assert.rejects(
    () =>
      applyOrderPrefillWorkspace(
        {baseRevision: 7, data: fx.data, prefillRunId: proposal.runId},
        undefined,
        conflictVersionFetch,
      ),
    err => {
      assert.ok(err instanceof BotsRequestError);
      assert.equal(err.status, 409);
      assert.equal(err.appliedQuoteId, null);
      assert.equal(err.revision, 10);
      return true;
    },
  );
});

test('bot-desktop-client triggerOwnRun forwards order_prefill kind and companyId', async () => {
  const captured: unknown[] = [];
  const bridge: BotDesktopBridge = {
    async getStatus() {
      return {...idleBotDesktopStatus(1), available: true, cliState: 'ready', deviceBound: true};
    },
    async checkCli() {
      return {...idleBotDesktopStatus(1), available: true, cliState: 'ready', deviceBound: true};
    },
    async setDefaultEffort() {
      return {...idleBotDesktopStatus(1), available: true, cliState: 'ready', deviceBound: true};
    },
    async startSmokeTest() {
      return {
        ok: true,
        runId: 's1',
        phase: 'completed',
        durationMs: 10,
        timings: {resolveMs: 1, startupMs: 2, totalMs: 10},
        output: {ok: true, summary: 'ok', proposedStage: null, riskCount: 0},
        error: '',
      };
    },
    async cancelRun() {
      return {ok: true, cancelled: true};
    },
    async revokeDevice() {
      return idleBotDesktopStatus(2);
    },
    onStatus() {
      return () => {};
    },
    onProgress() {
      return () => {};
    },
    async bindServerDevice() {
      return {ok: true, deviceId: 'dev-1', fingerprintShort: 'abcd1234'};
    },
    async savePolicyWithDevice() {
      return {ok: true};
    },
    async triggerOwnRun(input) {
      captured.push(input);
      return {ok: true, runId: 'run-prefill-99', deduplicated: false};
    },
    async getSchedulerStatus() {
      return {...idleBotSchedulerStatus(), available: true, serverBound: true, deviceId: 'dev-1'};
    },
    async setSchedulerPaused(paused) {
      return {...idleBotSchedulerStatus(), available: true, serverBound: true, paused};
    },
  };

  const mockWin: BotWindowLike = {tradeKitDesktop: {bot: bridge}};
  const client = createBotDesktopClient({getWindow: () => mockWin});
  const opId = generateBotOperationId('prefill');
  const res = await client.triggerOwnRun({
    operationId: opId,
    kind: 'order_prefill',
    threadId: 'thread-77',
    companyId: 'company-main',
  });

  assert.equal(res.ok, true);
  assert.equal(res.runId, 'run-prefill-99');
  assert.deepEqual(captured, [
    {
      operationId: opId,
      kind: 'order_prefill',
      threadId: 'thread-77',
      companyId: 'company-main',
    },
  ]);
  client.dispose();
});

test('TTL formatting distinguishes active, urgent, and expired proposals cleanly', () => {
  const now = Date.parse('2026-12-19T12:00:00.000Z');
  const normal = formatPrefillRemainingTtl('2026-12-20T06:30:00.000Z', false, now);
  assert.equal(normal.isExpired, false);
  assert.equal(normal.isUrgent, false);
  assert.match(normal.label, /剩余 18 小时 30 分/);

  const urgent = formatPrefillRemainingTtl('2026-12-19T12:45:00.000Z', false, now);
  assert.equal(urgent.isExpired, false);
  assert.equal(urgent.isUrgent, true);
  assert.equal(urgent.label, '剩余 45 分钟');

  const expired = formatPrefillRemainingTtl('2026-12-19T11:59:00.000Z', false, now);
  assert.equal(expired.isExpired, true);
  assert.equal(expired.label, '已过期');
});

test('PR-B4 frontend enforces zero auto PDF/share/outbound send, zero decorative Emoji, zero dangerouslySetInnerHTML, and proper route/reminder gates', () => {
  const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  const files = [
    'src/shared/bots-client.ts',
    'src/shared/bot-desktop-client.ts',
    'src/bots/order-prefill-builder.ts',
    'src/bots/OrderPrefillReview.tsx',
    'src/bots/BotsPage.tsx',
    'src/App.tsx',
    'src/chat/ChatPage.tsx',
    'src/styles/theme/bots.css',
  ];

  for (const relPath of files) {
    const content = readFileSync(join(process.cwd(), relPath), 'utf8');
    assert.equal(emojiRegex.test(content), false, `Found disallowed emoji in ${relPath}`);
  }

  for (const relPath of [
    'src/bots/order-prefill-builder.ts',
    'src/bots/OrderPrefillReview.tsx',
    'src/bots/BotsPage.tsx',
    'src/chat/ChatPage.tsx',
  ]) {
    const content = readFileSync(join(process.cwd(), relPath), 'utf8');
    assert.equal(
      content.includes('dangerouslySetInnerHTML'),
      false,
      `Found dangerouslySetInnerHTML in ${relPath}`,
    );
  }

  // Zero automatic PDF export, share creation, or outbound messaging in order prefill flow.
  const reviewSrc = readFileSync(join(process.cwd(), 'src/bots/OrderPrefillReview.tsx'), 'utf8');
  const builderSrc = readFileSync(join(process.cwd(), 'src/bots/order-prefill-builder.ts'), 'utf8');
  for (const forbidden of [
    'generatePdf',
    'buildOrderArchive',
    'pdf-client',
    '/api/share',
    'createShare',
    'OrderWizard',
    'sendMessage',
  ]) {
    assert.equal(reviewSrc.includes(forbidden), false, `Forbidden reference ${forbidden} in OrderPrefillReview.tsx`);
    assert.equal(builderSrc.includes(forbidden), false, `Forbidden reference ${forbidden} in order-prefill-builder.ts`);
  }

  // Route /bots/prefill/:runId must be gated by openAccess.
  const appSrc = readFileSync(join(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.match(
    appSrc,
    /path="\/bots\/prefill\/:runId"[\s\S]*openAccess\s*\?\s*<Navigate to="\/" replace\/>/,
  );

  // #32 ReminderBar must display plain-text Chinese template reference when draftZhReference is present.
  const chatSrc = readFileSync(join(process.cwd(), 'src/chat/ChatPage.tsx'), 'utf8');
  const orderActionSrc = readFileSync(join(process.cwd(), 'src/chat/ChatOrderAction.tsx'), 'utf8');
  assert.ok(chatSrc.includes('className="chat-reminder-zh-ref"'));
  assert.ok(chatSrc.includes('中文对照（模板原文）：{item.draftZhReference}'));
  assert.ok(orderActionSrc.includes('正在生成单证…'));
  assert.ok(orderActionSrc.includes("kind: 'order_prefill'"));
});
