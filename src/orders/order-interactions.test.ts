import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {upgradeCompanyWorkspace} from '../companies.ts';
import {automaticBank, copyOrder, createOrder, documentView, emptyBank, fillSeller} from '../documents.ts';
import {seed} from '../seed.fixture.ts';
import {availableOrderTemplates, restoreAt, undoSellerFill} from './interactions.ts';
import {suggestedTradeCode, switchTrade} from './trade.ts';

test('new order choices use all active templates of this company for both admins and members', () => {
  const data = upgradeCompanyWorkspace(seed());
  const company = data.companies![0];
  const [standard] = availableOrderTemplates(data, company, 'admin');
  assert.deepEqual(availableOrderTemplates(data, company, 'admin'), [standard]);
  assert.deepEqual(availableOrderTemplates(data, company, 'member'), [standard]);
  data.companyTemplates!.push({...standard, id: 'custom', disabled: false},
    {...standard, id: 'disabled', disabled: true},
    {...standard, id: 'different-company', companyId: 'other'});
  assert.deepEqual(availableOrderTemplates(data, company, 'admin').map(t => t.id), [standard.id, 'custom']);
  assert.deepEqual(availableOrderTemplates(data, company, 'member').map(t => t.id), [standard.id, 'custom']);
  assert.deepEqual(
    availableOrderTemplates(data, {...company, defaultTemplateId: 'disabled'}, 'member').map(t => t.id),
    [standard.id, 'custom'],
  );
});

test('only one usable bank fills an absent or blank snapshot and keeps any manual entry', () => {
  const bank = {...emptyBank(), account: 'test-account', id: 'bank', name: '测试银行', disabled: false};
  const disabled = {...bank, id: 'inactive', disabled: true};
  const details = {...emptyBank(), account: 'test-account'};
  assert.deepEqual(automaticBank([bank]), details);
  assert.deepEqual(automaticBank([bank, disabled], emptyBank()), details);
  assert.equal(automaticBank([bank], {...emptyBank(), bankAddress: '自填地址'}), undefined);
  assert.equal(automaticBank([bank, {...bank, id: 'other'}]), undefined);
  assert.equal(automaticBank([disabled]), undefined);
  assert.equal(automaticBank([{...bank, account: ' '}]), undefined);
  assert.equal(automaticBank([{...bank, bank: '仅填开户行', account: ''}]), undefined);
});

test('disabled template bank keeps manual selection prompt instead of silently substituting another bank', () => {
  const data = upgradeCompanyWorkspace(seed());
  const company = data.companies![0];
  const template = data.companyTemplates!.find(t => t.id === company.defaultTemplateId)!;
  const bankA = {...emptyBank(), id: 'bank-a', name: '账号 A', bank: 'Bank A', account: '111-111', disabled: true};
  const bankBComplete = {...emptyBank(), id: 'bank-b', name: '账号 B', bank: 'Bank B', account: '222-222', disabled: false};
  const bankBIncomplete = {...emptyBank(), id: 'bank-b', name: '账号 B', bank: 'Bank B', account: '', disabled: false};

  // Case 1: template bound to disabled bank A, company has sole active bank B -> must stay undefined to prompt user
  company.banks = [bankA, bankBComplete];
  template.bankId = bankA.id;
  const withDisabled = createOrder(data.templates[0], data, company.id);
  assert.equal(withDisabled.doc!.bank, undefined);
  assert.equal(documentView(withDisabled, 'proforma').doc!.bank, undefined);
  assert.equal(documentView(withDisabled, 'commercial').doc!.bank, undefined);

  // Case 2: template unbound, sole active bank B is complete -> auto-filled on both invoices
  template.bankId = '';
  const withComplete = createOrder(data.templates[0], data, company.id);
  assert.equal(withComplete.doc!.bank?.account, '222-222');
  assert.equal(documentView(withComplete, 'proforma').doc!.bank?.account, '222-222');
  assert.equal(documentView(withComplete, 'commercial').doc!.bank?.account, '222-222');

  // Case 3: template unbound, sole active bank B lacks account number -> not auto-filled
  company.banks = [bankA, bankBIncomplete];
  const withIncomplete = createOrder(data.templates[0], data, company.id);
  assert.deepEqual(withIncomplete.doc!.bank, emptyBank());
  assert.deepEqual(documentView(withIncomplete, 'proforma').doc!.bank, emptyBank());
  assert.deepEqual(documentView(withIncomplete, 'commercial').doc!.bank, emptyBank());
});

test('only new orders take the sole bank and opening the buyer page leaves blank snapshots alone', () => {
  const data = upgradeCompanyWorkspace(seed());
  const company = data.companies![0];
  const template = data.companyTemplates!.find(t => t.id === company.defaultTemplateId)!;
  const bank = {...emptyBank(), account: 'test-account'};
  template.bankId = '';
  const saved = createOrder(data.templates[0], data, company.id);
  saved.doc!.bank = emptyBank();
  data.quotes = [saved];
  company.banks = [{...bank, id: 'bank', name: '测试银行', disabled: false}];

  const next = createOrder(data.templates[0], data, company.id);
  assert.deepEqual(next.doc!.bank, bank);
  company.banks[0].account = 'changed-account';
  assert.deepEqual(next.doc!.bank, bank);
  assert.deepEqual(documentView(saved, 'proforma').doc!.bank, emptyBank());
  assert.deepEqual(copyOrder(saved, data).doc!.bank, emptyBank());
  delete saved.doc!.bank;
  assert.equal(documentView(saved, 'commercial').doc!.bank, undefined);
  const seller = ['Parties', 'ProductStep', 'TermsStep']
    .map(name => readFileSync(new URL(`./${name}.tsx`, import.meta.url), 'utf8')).join('\n');
  assert.match(seller, /function SellerStep\(/);
  assert.doesNotMatch(seller, /useEffect|automaticBank/, 'opening the seller section must not fill and save a bank');
});

test('additional freight suggests CFR, insurance suggests CIF, and changing port groups clears the origin', () => {
  assert.equal(suggestedTradeCode('EXW', ' 20 ', ''), 'CFR');
  assert.equal(suggestedTradeCode('FOB', '20', '10'), 'CIF');
  assert.equal(suggestedTradeCode('FOB', '', '10'), 'CIF');
  assert.equal(suggestedTradeCode('FOB', ' ', ''), undefined);
  assert.equal(suggestedTradeCode('DDP', '20', '10'), undefined);
  assert.deepEqual(switchTrade('FOB 天津', suggestedTradeCode('FOB', '20')!), {value: 'CFR', clearPlace: true});
});

test('undo restores the original position without replacing edits to surviving entries or duplicating items', () => {
  const removed = {id: 'b', text: '原内容'};
  const items = [{id: 'a', text: '新修改'}, {id: 'c', text: '其他内容'}];
  restoreAt(items, removed, 1);
  restoreAt(items, removed, 1);
  assert.deepEqual(items, [{id: 'a', text: '新修改'}, removed, {id: 'c', text: '其他内容'}]);
});

test('undo seller refill restores seller values and preserves edits made after the refill', () => {
  const data = upgradeCompanyWorkspace(seed());
  const company = data.companies![0];
  const original = createOrder(data.templates[0], data, company.id);
  original.company.name = '原卖方';
  original.company.partner = '原当地联系方';
  original.doc!.sellerRegistration = '原登记号';
  const filled = structuredClone(original);
  fillSeller(filled, company);
  const current = structuredClone(filled);
  current.company.phone = '后来修改的电话';
  current.doc!.buyerAddress = '后来修改的买方地址';
  undoSellerFill(current, original, filled);
  assert.deepEqual(current.company, {...original.company, phone: '后来修改的电话'});
  assert.equal(current.doc!.sellerRegistration, '原登记号');
  assert.equal(current.doc!.buyerAddress, '后来修改的买方地址');
  assert.deepEqual(current.doc!.bank, original.doc!.bank);
});

test('undo seller refill restores an older order’s bank snapshot without wiping later bank edits', () => {
  const data = upgradeCompanyWorkspace(seed());
  const company = data.companies![0];
  const original = createOrder(data.templates[0], data, company.id);
  delete original.companyTemplate;
  delete original.doc!.bank;
  const filled = structuredClone(original);
  fillSeller(filled, {...company, bank: {...emptyBank(), account: '填入的账号'}});
  const current = structuredClone(filled);
  undoSellerFill(current, original, filled);
  assert.equal(current.doc!.bank, undefined);

  const edited = structuredClone(filled);
  edited.doc!.bank!.swift = 'TEST-SWIFT';
  undoSellerFill(edited, original, filled);
  assert.deepEqual(edited.doc!.bank, {...filled.doc!.bank, swift: 'TEST-SWIFT'});
});

test('undo seller refill keeps the full bank details when the account number was edited', () => {
  const data = upgradeCompanyWorkspace(seed());
  const company = data.companies![0];
  const original = createOrder(data.templates[0], data, company.id);
  delete original.companyTemplate;
  original.company.name = '原卖方';
  original.doc!.bank = {...emptyBank(), bank: '原银行', swift: 'OLD-SWIFT'};
  const filled = structuredClone(original);
  fillSeller(filled, {...company, bank: {...emptyBank(), bank: '新银行', swift: 'NEW-SWIFT', bankAddress: '新地址'}});
  const current = structuredClone(filled);
  current.doc!.bank!.account = 'EDITED-ACCOUNT';
  assert.equal(undoSellerFill(current, original, filled), true);
  assert.equal(current.company.name, '原卖方');
  assert.deepEqual(current.doc!.bank, {...filled.doc!.bank, account: 'EDITED-ACCOUNT'});

  assert.equal(undoSellerFill(filled, original, structuredClone(filled)), false);
  assert.deepEqual(filled.doc!.bank, original.doc!.bank);
  assert.notEqual(filled.doc!.bank, original.doc!.bank);
});
