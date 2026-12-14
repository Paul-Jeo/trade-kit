import test from 'node:test';
import assert from 'node:assert/strict';
import {seed, type Quote} from './domain.ts';
import {upgradeCompanyWorkspace} from './companies.ts';
import {createOrder} from './documents.ts';
import {create as createCustomer, pickIntoOrder} from './customers.ts';
import {advanceToDeal} from './orders/stage.ts';
import {buildPublicOrderShare, publicShareIssues} from './share-view.ts';
import {calculatePvPricing} from './products/pv-pricing.ts';
import {computeCrmDashboard, filterCrmCustomers} from './crm/model.ts';
import {mergeDrawerDraftChanges, overlayDeferredFeishuRecord} from './crm/drafts.ts';
import {createCrmLog, logsForCustomer, mergeFeishuLogs} from './crm/logs.ts';
import {mergeFeishuCustomers} from './crm/merge.ts';
import {buildPendingFeishuPushItems, patchCustomerCrm, reconcileQueuedFeishuItem, restoreArchivedCustomer} from './crm/writeback.ts';
import {brandTone, splitBrands, stageTone, volumeTone} from './crm/palette.ts';
import {validateData} from '../server/validation.ts';

test('public order share strips internal notes, respects hideTotal/hidden columns, and preserves customer terms', () => {
  const data = upgradeCompanyWorkspace(seed());
  const c1 = createCustomer({
    name: 'Cebu SunGrid Builders',
    address: 'Cebu City',
    contact: 'Rodel',
    phone: '+63 917 882 1042',
    registration: 'TIN-123',
    email: 'rodel@cebu.ph',
    note: 'SECRET_COST_0.52_MARGIN_5PCT',
  });
  let q: Quote = pickIntoOrder(createOrder(data.templates[0], data, data.companies![0].id), c1).order;
  q.doc!.label = 'INTERNAL_ONLY_PROFIT_NOTE';
  q.doc!.docs!.quotation.terms = [{id: 't1', text: 'FOB China, excluding ocean freight.'}];
  q.currency = 'USD';
  const row1 = q.schemes[0].products[0];
  row1.name = 'JA Solar 715W';
  row1.quantity = '100';
  row1.price = '58.63';
  const row2 = {...structuredClone(row1), id: 'unbought-2', name: 'UNBOUGHT_OPTION_B', price: '99.99'};
  q.schemes[0].products.push(row2);
  q = advanceToDeal(q, [row1.id]);

  // Normal proforma share: strips unbought items & internal notes
  const share = buildPublicOrderShare(q, 'proforma');
  const serialized = JSON.stringify(share);
  assert.ok(!serialized.includes('INTERNAL_ONLY_PROFIT_NOTE'));
  assert.ok(!serialized.includes('SECRET_COST_0.52_MARGIN_5PCT'));
  assert.ok(!serialized.includes('UNBOUGHT_OPTION_B'));
  assert.equal(share.lines.length, 1);
  assert.equal(share.total, 'USD 5,863.00');

  // Quotation with only line-amount column hidden still keeps allowed fees & grand total,
  // and omits conflicting invoice incoterm when quotation remarks exist.
  q.doc!.incoterm = 'CIF Manila';
  q.schemes[0].fees = [{id: 'f1', name: 'Handling', amount: '100'}];
  q.schemes[0].hideTotal = false;
  q.companyTemplate!.docs.quotation.columns = q.companyTemplate!.docs.quotation.columns.map(col =>
    col.key === 'amount' ? {...col, visible: false} : col,
  );
  const amountColHidden = buildPublicOrderShare(q, 'quotation');
  assert.equal(amountColHidden.showAmount, false);
  assert.equal(amountColHidden.hideTotal, false);
  assert.equal(amountColHidden.lines[0].amount, undefined);
  assert.equal(amountColHidden.fees.length, 1);
  assert.ok(amountColHidden.total && amountColHidden.total.startsWith('USD '));
  assert.equal(amountColHidden.incoterm, '');
  assert.deepEqual(amountColHidden.terms, ['FOB China, excluding ocean freight.']);

  // Quotation with hideTotal + hidden price/amount columns + terms
  q.schemes[0].hideTotal = true;
  q.companyTemplate!.docs.quotation.columns = q.companyTemplate!.docs.quotation.columns.map(col =>
    col.key === 'price' || col.key === 'amount' ? {...col, visible: false} : col,
  );
  const hiddenShare = buildPublicOrderShare(q, 'quotation');
  assert.equal(hiddenShare.showUnitPrice, false);
  assert.equal(hiddenShare.showAmount, false);
  assert.equal(hiddenShare.hideTotal, true);
  assert.equal(hiddenShare.total, undefined);
  assert.equal(hiddenShare.lines[0].unitPrice, undefined);
  assert.equal(hiddenShare.lines[0].amount, undefined);
  assert.deepEqual(hiddenShare.terms, ['FOB China, excluding ocean freight.']);
});

test('PV pricing calculator uses consistent unrounded redline boundary and guards invalid zero watts', () => {
  const safe = calculatePvPricing({rmbPerW: '0.52', marginPct: '5', fxRate: '6.7', watts: '715'});
  assert.equal(safe.valid, true);
  assert.equal(safe.panelValid, true);
  assert.equal(safe.usdPerW, '0.081');
  assert.equal(safe.overRedline, false);

  // Boundary case: 0.604 / 6.7 = 0.090149... > 0.090 -> BOTH overRedline and maxSafeMarginPct agree it exceeds redline
  const boundary = calculatePvPricing({rmbPerW: '0.604', marginPct: '0', fxRate: '6.7', watts: '715'});
  assert.equal(boundary.valid, true);
  assert.equal(boundary.overRedline, true);
  assert.equal(boundary.maxSafeMarginPct, '成本已超红线');
  assert.equal(boundary.usdPerPanel, '64.46');

  // Zero watts must not allow filling '—' into product price
  const zeroWatt = calculatePvPricing({rmbPerW: '0.52', marginPct: '5', fxRate: '6.7', watts: '0'});
  assert.equal(zeroWatt.valid, true);
  assert.equal(zeroWatt.panelValid, false);
  assert.equal(zeroWatt.usdPerPanel, '—');
});

test('Feishu CRM merge keeps distinct recordIds with identical names separate and guarantees unique IDs', () => {
  const existingUnbound = createCustomer({
    name: '張承民',
    address: 'Pasay City Full Billing Address',
    contact: 'Chengmin Zhang',
    phone: '+63 900 111 2222',
    registration: 'PH-TAX-9988',
    email: 'zhang@example.com',
    note: '手工补充的财务备注',
  });

  // First sync: binds unbound manual customer + adds rec_a Alex Tan
  const first = mergeFeishuCustomers([existingUnbound], [
    {record_id: 'rec_z1', customer: '張承民', tier_code: 'A', stage: '④ 议价/核运费', owner: '彭鑫宇'},
    {record_id: 'rec_a', customer: 'Alex Tan', tier_code: 'A', stage: '③ 已报价/方案', owner: '彭鑫宇'},
  ]);
  assert.equal(first.updated, 1);
  assert.equal(first.added, 1);
  const alexA = first.customers.find(c => c.crm?.recordId === 'rec_a')!;
  alexA.registration = 'TIN-A';

  // Second sync: another distinct Feishu record rec_b also named "Alex Tan" must NOT overwrite rec_a
  const second = mergeFeishuCustomers(first.customers, [
    {record_id: 'rec_b', customer: 'Alex Tan', tier_code: 'B', stage: '① 新线索/未破冰', city_port: 'Davao'},
  ]);
  assert.equal(second.added, 1);
  assert.equal(second.customers.filter(c => c.name === 'Alex Tan').length, 2);
  assert.equal(second.customers.find(c => c.crm?.recordId === 'rec_a')?.registration, 'TIN-A');
  assert.equal(second.customers.find(c => c.crm?.recordId === 'rec_b')?.registration, '');

  // Third sync: rename rec_a and re-import both -> zero duplicate IDs and passes validateData
  const renamed = mergeFeishuCustomers(second.customers, [
    {record_id: 'rec_a', customer: 'Alex Tan Manila', tier_code: 'A', stage: '⑤ 逼单待定金'},
    {record_id: 'rec_b', customer: 'Alex Tan', tier_code: 'B', stage: '② 需求摸底'},
  ]);
  const ids = renamed.customers.map(c => c.id);
  assert.equal(new Set(ids).size, ids.length);
  const ws = seed();
  ws.customers = renamed.customers;
  assert.doesNotThrow(() => validateData(ws));

  // Same-batch ambiguous same-name import must NOT bind arbitrarily to a single unbound local record
  const localAlex = createCustomer({name: 'Alex Tan', address: 'Manila', contact: '', phone: '', registration: 'TIN-MNL', email: '', note: ''});
  const batchSameName = mergeFeishuCustomers([localAlex], [
    {record_id: 'rec_davao', customer: 'Alex Tan', city_port: 'Davao', whatsapp: '+639111'},
    {record_id: 'rec_mnl', customer: 'Alex Tan', city_port: 'Manila', whatsapp: '+639222'},
  ]);
  assert.equal(batchSameName.customers.length, 3);
  assert.equal(batchSameName.customers[0].crm?.recordId, undefined);
  assert.equal(batchSameName.customers[0].registration, 'TIN-MNL');

  // Follow-up logs with explicit customerId never leak across same-name customers
  const cA = batchSameName.customers[1];
  const cB = batchSameName.customers[2];
  const logA = createCrmLog({customerId: cA.id, customerName: cA.name, channel: 'Meta', actionType: '跟进', summary: '仅属于 Davao Alex', detail: '', owner: 'Yuri'});
  assert.equal(logsForCustomer([logA], cA, batchSameName.customers).length, 1);
  assert.equal(logsForCustomer([logA], cB, batchSameName.customers).length, 0);
});

test('public share omits template-hidden model/spec, reconciles freight/insurance/discount, and blocks incomplete drafts (T04-F2/F7/F8)', () => {
  const data = upgradeCompanyWorkspace(seed());
  const blankDraft = createOrder(data.templates[0], data, data.companies![0].id);
  // Blank buyer + empty product fails formal quotation validation
  assert.ok(publicShareIssues(blankDraft, 'quotation').length > 0);

  const c1 = createCustomer({
    name: 'Manila Grid Corp',
    address: 'Manila',
    contact: 'Carlo',
    phone: '+63 917 000 1111',
    registration: '',
    email: 'carlo@grid.ph',
    note: '',
  });
  const q = pickIntoOrder(createOrder(data.templates[0], data, data.companies![0].id), c1).order;
  q.currency = 'USD';
  const row = q.schemes[0].products[0];
  row.name = 'Solar Panel 715W';
  row.model = 'SECRET_SUPPLIER_MODEL_999';
  row.spec = 'SECRET_INTERNAL_SPEC_XYZ';
  row.quantity = '100';
  row.price = '49';
  q.schemes[0].fees = [{id: 'f1', name: 'Handling Fee', amount: '100'}];
  q.schemes[0].freight = '400';
  q.schemes[0].insurance = '50';
  q.schemes[0].discount = '100';
  // Hide model and spec via company template columns
  if (q.companyTemplate?.docs?.quotation?.columns) {
    q.companyTemplate.docs.quotation.columns = q.companyTemplate.docs.quotation.columns.map(col =>
      col.key === 'model' || col.key === 'spec' ? {...col, visible: false} : col,
    );
  }
  assert.equal(publicShareIssues(q, 'quotation').length, 0);

  const share = buildPublicOrderShare(q, 'quotation');
  const json = JSON.stringify(share);
  assert.ok(!json.includes('SECRET_SUPPLIER_MODEL_999'));
  assert.ok(!json.includes('SECRET_INTERNAL_SPEC_XYZ'));
  assert.equal(share.lines[0].model, undefined);
  assert.equal(share.lines[0].spec, undefined);

  // Every fee/freight/insurance/discount row appears and reconciles to USD 5,350.00
  assert.equal(share.total, 'USD 5,350.00');
  assert.deepEqual(share.fees, [
    {name: 'Handling Fee', amount: '100.00'},
    {name: 'Freight', amount: '400.00'},
    {name: 'Insurance', amount: '50.00'},
    {name: 'Discount', amount: '-100.00'},
  ]);
});

test('re-importing an older Feishu cache never overwrites locally edited CRM stage, tier, or summary (T04-F4)', () => {
  const feishuV1 = [
    {record_id: 'rec_p1', customer: 'Davao Power Co', tier_code: 'B', stage: '① 新线索/未破冰', latest_summary: '旧飞书摘要'},
  ];
  const initial = mergeFeishuCustomers([], feishuV1);
  assert.equal(initial.added, 1);

  // User upgrades customer inside workbench to A-tier / 已成交 with new summary
  const edited = patchCustomerCrm(initial.customers[0], {
    tier: 'A',
    stage: '⑥ 已成交',
    latestSummary: '已收 30% 定金',
  });

  // Re-importing the exact same older Feishu snapshot must NOT revert workbench edits
  const reimportSame = mergeFeishuCustomers([edited], feishuV1);
  assert.equal(reimportSame.unchanged, 1);
  assert.equal(reimportSame.customers[0].crm?.tier, 'A');
  assert.equal(reimportSame.customers[0].crm?.stage, '⑥ 已成交');
  assert.equal(reimportSame.customers[0].crm?.latestSummary, '已收 30% 定金');

  // Even a different Feishu snapshot protects locally edited AND deliberately cleared CRM fields
  const clearedSummary = patchCustomerCrm(edited, {latestSummary: undefined});
  const reimportOther = mergeFeishuCustomers([clearedSummary], [
    {record_id: 'rec_p1', customer: 'Davao Power Co', tier_code: 'C', stage: '② 需求摸底', latest_summary: '另一个旧摘要', city_port: 'Davao Port'},
  ]);
  assert.equal(reimportOther.preservedLocal, 1);
  assert.equal(reimportOther.customers[0].crm?.tier, 'A');
  assert.equal(reimportOther.customers[0].crm?.stage, '⑥ 已成交');
  assert.equal(reimportOther.customers[0].crm?.latestSummary, undefined);

  // Follow-up logs from Feishu Base merge idempotently by record_id and bind to matching customerId
  const logs1 = mergeFeishuLogs([], [
    {record_id: 'log001', time: '2026-12-10 13:00', customer: 'Davao Power Co', customer_record_ids: ['rec_p1'], channel: 'WhatsApp', action_type: '发送报价', summary: '已发 715W FOB 报价', detail: '$0.082/W', owner: '彭鑫宇'},
  ], reimportOther.customers);
  assert.equal(logs1.added, 1);
  assert.equal(logs1.logs[0].customerId, reimportOther.customers[0].id);
  const logs2 = mergeFeishuLogs(logs1.logs, [
    {record_id: 'log001', time: '2026-12-10 13:00', customer: 'Davao Power Co', customer_record_ids: ['rec_p1'], channel: 'WhatsApp', action_type: '发送报价', summary: '已发 715W FOB 报价', detail: '$0.082/W', owner: '彭鑫宇'},
  ], reimportOther.customers);
  assert.equal(logs2.added, 0);
  assert.equal(logs2.logs.length, 1);

  // Synced (non-locally-edited) customer reflects fields explicitly cleared on Feishu side (F8),
  // even when preceded by a partial legacy cache that omitted the field.
  const synced1 = mergeFeishuCustomers([], [
    {record_id: 'rec_clear', customer: 'Clear Test Co', tier_code: 'B', stage: '② 需求摸底', needs: '旧规格', next_action: '旧动作'},
  ]);
  assert.equal(synced1.customers[0].crm?.needs, '旧规格');
  const syncedOmitted = mergeFeishuCustomers(synced1.customers, [
    {record_id: 'rec_clear', customer: 'Clear Test Co', tier_code: 'B', stage: '③ 已报价/方案'},
  ]);
  assert.equal(syncedOmitted.customers[0].crm?.needs, '旧规格');
  const syncedCleared = mergeFeishuCustomers(syncedOmitted.customers, [
    {record_id: 'rec_clear', customer: 'Clear Test Co', tier_code: 'B', stage: '③ 已报价/方案', needs: '', next_action: '新动作'},
  ]);
  assert.equal(syncedCleared.customers[0].crm?.needs, undefined);
  assert.equal(syncedCleared.customers[0].crm?.nextAction, '新动作');
});

test('CRM drilldown filters (stage/brand/volume/unassigned owner) and pastel palette mapping work deterministically', () => {
  const c1 = createCustomer({name: 'SunGrid PH', address: '', contact: '', phone: '', registration: '', email: '', note: ''});
  c1.crm = {tier: 'A', stage: '③ 已报价/方案', brands: '晶澳 JA, 隆基 LONGi', volume: '≥450kW 整柜大单', owner: '彭鑫宇'};
  const c2 = createCustomer({name: 'Cebu Home', address: '', contact: '', phone: '', registration: '', email: '', note: ''});
  c2.crm = {tier: 'B', stage: '② 需求摸底', brands: '天合 Trina', volume: '', owner: ''};
  const all = [c1, c2];

  assert.equal(filterCrmCustomers(all, {archived: false, quickFilter: 'all', owner: '', tier: '', stage: '③ 已报价/方案', query: ''}).length, 1);
  assert.equal(filterCrmCustomers(all, {archived: false, quickFilter: 'all', owner: '', tier: '', brand: '晶澳 JA', query: ''}).length, 1);
  assert.equal(filterCrmCustomers(all, {archived: false, quickFilter: 'all', owner: '', tier: '', volume: '未分级', query: ''}).length, 1);
  assert.equal(filterCrmCustomers(all, {archived: false, quickFilter: 'all', owner: '未分配', tier: '', query: ''}).length, 1);

  assert.equal(stageTone('⑥ 已成交'), 'emerald');
  assert.equal(brandTone('晶澳 JA'), 'emerald');
  assert.equal(volumeTone('≥450kW 整柜大单'), 'emerald');
  assert.equal(volumeTone('100–450kW 中单'), 'sky');
  assert.notEqual(volumeTone('100–450kW 中单'), volumeTone('≥450kW 整柜大单'));
  assert.deepEqual(splitBrands('晶澳 JA, 隆基 LONGi'), ['晶澳 JA', '隆基 LONGi']);

  // Brand counting & drilldown share identical delimiter (、/，/,) and case normalization (F6)
  const c3 = createCustomer({name: 'Brand Case A', address: '', contact: '', phone: '', registration: '', email: '', note: ''});
  c3.crm = {tier: 'A', stage: '② 需求摸底', brands: 'TRINA、晶澳 JA'};
  const c4 = createCustomer({name: 'Brand Case B', address: '', contact: '', phone: '', registration: '', email: '', note: ''});
  c4.crm = {tier: 'B', stage: '② 需求摸底', brands: 'Trina, trina'};
  const dash = computeCrmDashboard([c3, c4]);
  const trinaStat = dash.byBrand.find(b => b.label.toLowerCase() === 'trina');
  assert.equal(trinaStat?.count, 2);
  assert.equal(filterCrmCustomers([c3, c4], {archived: false, quickFilter: 'all', owner: '', tier: '', brand: trinaStat!.label, query: ''}).length, 2);
});

test('F9: mergeDrawerDraftChanges merges note-only edit onto latest Feishu stage/tier without reverting, and flags true same-field conflicts', () => {
  const base = {
    name: 'Manila Solar', address: 'Manila', contact: 'Juan', phone: '', registration: '', email: '', note: '',
    crm: {recordId: 'recF9001', tier: 'B' as const, stage: '① 新线索/未破冰' as const, needs: '100kW'},
  };
  const editedNoteOnly = {...base, note: '已确认需要英文 PDF'};
  const latestFromFeishu = {
    ...base,
    crm: {...base.crm, tier: 'A' as const, stage: '③ 已报价/方案' as const},
  };
  const okRes = mergeDrawerDraftChanges(base, editedNoteOnly, latestFromFeishu);
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.merged.note, '已确认需要英文 PDF');
    assert.equal(okRes.merged.crm?.stage, '③ 已报价/方案');
    assert.equal(okRes.merged.crm?.tier, 'A');
    assert.deepEqual(okRes.changedCrmKeys, []);
  }

  // Same-field conflict: user moved stage to ② while Feishu moved stage to ③
  const editedStage = {...base, crm: {...base.crm, stage: '② 需求摸底' as const}};
  const conflictRes = mergeDrawerDraftChanges(base, editedStage, latestFromFeishu);
  assert.equal(conflictRes.ok, false);
  if (!conflictRes.ok) {
    assert.ok(conflictRes.conflicts.includes('销售阶段'));
  }
});

test('F3 & F2: offline fallback never overwrites existing stage/tier, while live pull reports stageOrTierChangedIds for undo invalidation', () => {
  const cur = createCustomer({name: 'Cebu Grid', address: '', contact: '', phone: '', registration: '', email: '', note: ''});
  cur.crm = {recordId: 'recF3001', tier: 'A', stage: '③ 已报价/方案'};

  const offlineRes = mergeFeishuCustomers(
    [cur],
    [{record_id: 'recF3001', customer: 'Cebu Grid', tier_code: 'B', stage: '② 需求摸底', city_port: 'Cebu'}],
    {offlineFallback: true},
  );
  assert.equal(offlineRes.customers[0].crm?.stage, '③ 已报价/方案');
  assert.equal(offlineRes.customers[0].crm?.tier, 'A');
  assert.equal(offlineRes.customers[0].crm?.cityPort, 'Cebu');
  assert.deepEqual(offlineRes.stageOrTierChangedIds, []);

  // Live Feishu pull advancing stage to ④ reports the customer id so stale undo toasts are invalidated
  const liveRes = mergeFeishuCustomers(
    offlineRes.customers,
    [{record_id: 'recF3001', customer: 'Cebu Grid', tier_code: 'A', stage: '④ 议价/核运费', city_port: 'Cebu'}],
    {offlineFallback: false},
  );
  assert.equal(liveRes.customers[0].crm?.stage, '④ 议价/核运费');
  assert.deepEqual(liveRes.stageOrTierChangedIds, [cur.id]);
});

test('F4: buildPendingFeishuPushItems retains failed/pending writebacks across both active and archived D-tier customers', () => {
  const active = createCustomer({name: 'Active One', address: '', contact: '', phone: '', registration: '', email: '', note: ''});
  active.crm = {recordId: 'recF4001', tier: 'A', stage: '② 需求摸底'};
  const archived = createCustomer({name: 'Archived Fail', address: '', contact: '', phone: '', registration: '', email: '', note: ''});
  archived.crm = {recordId: 'recF4002', tier: 'B', stage: '① 新线索/未破冰'};

  const archivedPending = patchCustomerCrm(archived, {tier: 'D'});
  const pending = buildPendingFeishuPushItems([active, archivedPending]);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].customerId, archivedPending.id);
  assert.equal(pending[0].recordId, 'recF4002');
  assert.equal(pending[0].tier, 'D');
  assert.equal(pending[0].stage, undefined);

  // If the customer is restored to B before an old failed D-tier retry fires, reconcileQueuedFeishuItem drops stale D!
  const restored = restoreArchivedCustomer(archivedPending);
  assert.equal(reconcileQueuedFeishuItem(pending[0], restored), null);
  const freshPending = buildPendingFeishuPushItems([restored]);
  assert.equal(freshPending.length, 1);
  assert.equal(freshPending[0].tier, 'B');
  assert.deepEqual(reconcileQueuedFeishuItem(freshPending[0], restored), freshPending[0]);
});

test('F9 deferred live snapshot: drawer edits detect conflict against live Feishu pull that arrived while dirty', () => {
  const target = createCustomer({name: 'Davao Solar', address: '', contact: '', phone: '', registration: '', email: '', note: ''});
  target.crm = {recordId: 'recF9LIVE', tier: 'B', stage: '① 新线索/未破冰'};
  const base = {name: target.name, address: '', contact: '', phone: '', registration: '', email: '', note: '', crm: {...target.crm}};
  const editedStage = {...base, crm: {...base.crm, stage: '② 需求摸底' as const}};
  const deferredRecords = [{record_id: 'recF9LIVE', customer: 'Davao Solar', tier_code: 'B', stage: '③ 已报价/方案'}];

  const effectiveLatest = overlayDeferredFeishuRecord(target, base, deferredRecords);
  assert.equal(effectiveLatest.crm?.stage, '③ 已报价/方案');

  const conflictRes = mergeDrawerDraftChanges(base, editedStage, effectiveLatest);
  assert.equal(conflictRes.ok, false);
  if (!conflictRes.ok) {
    assert.ok(conflictRes.conflicts.includes('销售阶段'));
  }

  // Non-conflicting note edit merges cleanly onto Feishu's live stage ③
  const editedNote = {...base, note: '客户周一回复'};
  const okRes = mergeDrawerDraftChanges(base, editedNote, effectiveLatest);
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.merged.note, '客户周一回复');
    assert.equal(okRes.merged.crm?.stage, '③ 已报价/方案');
    assert.deepEqual(okRes.changedCrmKeys, []);
  }

  // Locally pending/unconfirmed stage ② must NOT be overwritten back to Feishu ① by deferred snapshot
  const pendingTarget = patchCustomerCrm(target, {stage: '② 需求摸底'});
  const pendingBase = {name: pendingTarget.name, address: '', contact: '', phone: '', registration: '', email: '', note: '', crm: {...pendingTarget.crm}};
  const staleRemote = [{record_id: 'recF9LIVE', customer: 'Davao Solar', tier_code: 'B', stage: '① 新线索/未破冰'}];
  const overlaidPending = overlayDeferredFeishuRecord(pendingTarget, pendingBase, staleRemote);
  assert.equal(overlaidPending.crm?.stage, '② 需求摸底');
  const noteOnPending = mergeDrawerDraftChanges(pendingBase, {...pendingBase, note: '仅改备注'}, overlaidPending);
  assert.equal(noteOnPending.ok, true);
  if (noteOnPending.ok) {
    assert.equal(noteOnPending.merged.crm?.stage, '② 需求摸底');
    assert.equal(noteOnPending.merged.note, '仅改备注');
    assert.deepEqual(noteOnPending.changedCrmKeys, []);
  }
});
