import test from 'node:test';
import assert from 'node:assert/strict';
import {type Quote} from './domain.ts';
import {seed} from './seed.fixture.ts';
import {newCompany, saveCompany, upgradeCompanyWorkspace} from './companies.ts';
import {createOrder} from './documents.ts';
import {create as createCustomer, pickIntoOrder} from './customers.ts';
import {advanceToDeal} from './orders/stage.ts';
import {buildPublicOrderShare, publicShareIssues} from './share-view.ts';
import {calculatePvPricing} from './products/pv-pricing.ts';
import {computeCrmDashboard, filterCrmCustomers} from './crm/model.ts';
import {mergeDrawerDraftChanges} from './crm/drafts.ts';
import {createCrmLog, logsForCustomer} from './crm/logs.ts';
import {brandTone, splitBrands, stageTone, volumeTone} from './crm/palette.ts';
import {validateData} from '../server/validation.ts';

function makeShareTestWorkspace() {
  const base = upgradeCompanyWorkspace(seed());
  const companyId = 'test-sample-co';
  const withCompany = saveCompany(base, {
    ...newCompany(),
    id: companyId,
    name: '示例贸易有限公司',
    nameEn: 'Sample Trade Co., Ltd.',
    address: '上海市示例路 100 号',
    addressEn: '100 Sample Road, Shanghai, China',
    contact: '陈经理',
    phone: '+86 21 5555 0100',
    email: 'sales@sample-trade.example',
  });
  return {data: upgradeCompanyWorkspace(withCompany), companyId};
}

test('public order share strips internal notes, respects hideTotal/hidden columns, and preserves customer terms', () => {
  const {data, companyId} = makeShareTestWorkspace();
  const c1 = createCustomer({
    name: 'Cebu SunGrid Builders',
    address: 'Cebu City',
    contact: 'Rodel',
    phone: '+63 917 882 1042',
    registration: 'TIN-123',
    email: 'rodel@cebu.ph',
    note: 'SECRET_COST_0.52_MARGIN_5PCT',
  });
  let q: Quote = pickIntoOrder(createOrder(data.templates[0], data, companyId), c1).order;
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

test('local CRM keeps namesake customers separate with unique IDs and isolated follow-up logs', () => {
  const cA = createCustomer({
    name: 'Alex Tan',
    address: 'Davao',
    contact: 'Alex',
    phone: '+639111',
    registration: 'TIN-A',
    email: '',
    note: '',
    crm: {tier: 'A', stage: '③ 已报价/方案', cityPort: 'Davao'},
  });
  const cB = createCustomer({
    name: 'Alex Tan',
    address: 'Manila',
    contact: 'Alex',
    phone: '+639222',
    registration: 'TIN-MNL',
    email: '',
    note: '',
    crm: {tier: 'B', stage: '② 需求摸底', cityPort: 'Manila'},
  });

  const all = [cA, cB];
  assert.equal(new Set(all.map(c => c.id)).size, 2);
  const ws = seed();
  ws.customers = all;
  assert.doesNotThrow(() => validateData(ws));

  const logA = createCrmLog({
    customerId: cA.id,
    customerName: cA.name,
    channel: 'Meta',
    actionType: '跟进',
    summary: '仅属于 Davao Alex',
    detail: '',
    owner: 'Yuri',
  });
  assert.equal(logsForCustomer([logA], cA, all).length, 1);
  assert.equal(logsForCustomer([logA], cB, all).length, 0);
});

test('public share omits template-hidden model/spec, reconciles freight/insurance/discount, and blocks incomplete drafts (T04-F2/F7/F8)', () => {
  const {data, companyId} = makeShareTestWorkspace();
  const blankDraft = createOrder(data.templates[0], data, companyId);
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
  const q = pickIntoOrder(createOrder(data.templates[0], data, companyId), c1).order;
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

test('CRM drilldown filters (stage/brand/volume/unassigned owner) and pastel palette mapping work deterministically', () => {
  const c1 = createCustomer({name: 'SunGrid PH', address: '', contact: '', phone: '', registration: '', email: '', note: ''});
  c1.crm = {tier: 'A', stage: '③ 已报价/方案', brands: '晶澳 JA, 隆基 LONGi', volume: '≥450kW 整柜大单', owner: '陈经理'};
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

test('mergeDrawerDraftChanges merges note-only edit onto latest stage/tier without reverting, and flags true same-field conflicts', () => {
  const base = {
    name: 'Manila Solar', address: 'Manila', contact: 'Juan', phone: '', registration: '', email: '', note: '',
    crm: {recordId: 'recF9001', tier: 'B' as const, stage: '① 新线索/未破冰' as const, needs: '100kW'},
  };
  const editedNoteOnly = {...base, note: '已确认需要英文 PDF'};
  const latestSaved = {
    ...base,
    crm: {...base.crm, tier: 'A' as const, stage: '③ 已报价/方案' as const},
  };
  const okRes = mergeDrawerDraftChanges(base, editedNoteOnly, latestSaved);
  assert.equal(okRes.ok, true);
  if (okRes.ok) {
    assert.equal(okRes.merged.note, '已确认需要英文 PDF');
    assert.equal(okRes.merged.crm?.stage, '③ 已报价/方案');
    assert.equal(okRes.merged.crm?.tier, 'A');
    assert.deepEqual(okRes.changedCrmKeys, []);
  }

  // Same-field conflict: drawer moved stage to ② while latest state moved stage to ③
  const editedStage = {...base, crm: {...base.crm, stage: '② 需求摸底' as const}};
  const conflictRes = mergeDrawerDraftChanges(base, editedStage, latestSaved);
  assert.equal(conflictRes.ok, false);
  if (!conflictRes.ok) {
    assert.ok(conflictRes.conflicts.includes('销售阶段'));
  }
});
