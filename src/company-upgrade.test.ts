// Locked by phase 001 (T005). Upgrading workspace data saved before company profiles
// existed changes the shape of real data, so this acceptance test came first.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initialWorkspace, type Data, type Quote} from './domain.ts';
import {seed} from './seed.fixture.ts';
import {createOrder} from './documents.ts';
import {translationFields} from './localization.ts';
import {validateData} from '../server/validation.ts';
import {findCompany, newCompany, upgradeCompanies, upgradeCompanyWorkspace, orderCompanyId} from './companies.ts';

// An order exactly as saved before phase 001 (no companyId, seller dongming).
const storedOrder = (): Quote => JSON.parse(readFileSync(new URL('../tests/freeze/vietnamese-order.json', import.meta.url), 'utf8')).order;

function oldWorkspace(): Data {
  const data = seed();
  data.company = {...data.company, contact: '测试联系人', phone: '+00 0000 0000', zalo: '+00 1111 1111', email: 'sales@example.test'};
  data.quotes[0].id = 'legacy-quote';
  const dongmingOrder = storedOrder();
  const huawangOrder = {...storedOrder(), id: 'order-huawang', number: 'OR-2026110202'};
  huawangOrder.doc = {...huawangOrder.doc!, seller: 'huawang'};
  data.quotes.push(dongmingOrder, huawangOrder);
  data.documentSettings = {
    seller: 'dongming', layout: 'dongming', accent: '#1E5D57',
    partner: {name: data.company.partner, address: data.company.partnerAddress},
    profiles: {
      dongming: {name: data.company.name, address: data.company.address, contact: data.company.contact, phone: data.company.phone, email: data.company.email, registration: '91000000TEST00001X',
        bank: {beneficiary: 'TEST TRADE CO LTD', account: '0000 1111 2222 3333', bank: 'EXAMPLE BANK', swift: 'EXAMPLEX', bankAddress: '1 EXAMPLE ROAD'}},
      huawang: {name: data.company.partner, address: data.company.partnerAddress, contact: '', phone: '', email: '', registration: 'VN-TEST-0001',
        bank: {beneficiary: 'TEST TRADING LLC', account: '9999 8888', bank: 'EXAMPLE VN BANK', swift: 'EXAMPLEV', bankAddress: '2 EXAMPLE STREET'}},
    },
  };
  return data;
}

test('old workspace data gains one seller profile with the local contact', () => {
  const data = oldWorkspace();
  data.company.partner = '旧公司联系方'; data.company.partnerAddress = '旧公司联系方地址';
  const original = structuredClone(data);
  const upgraded = upgradeCompanies(data);
  assert.deepEqual(data, original, 'the input is not modified');
  assert.deepEqual(upgraded.companies!.map(c => c.id), ['dongming']);
  const [dongming] = upgraded.companies!;
  const profiles = original.documentSettings!.profiles;
  const profile = profiles.dongming;
  assert.equal(dongming.name, profile.name);
  assert.equal(dongming.address, profile.address);
  assert.equal(dongming.registration, profile.registration);
  assert.deepEqual(dongming.bank, profile.bank);
  assert.equal(dongming.nameEn, '');
  assert.equal(dongming.addressEn, '');
  assert.equal(dongming.disabled, false);
  assert.equal(dongming.layout, 'dongming');
  assert.equal(dongming.accent, '#1E5D57');
  assert.equal(dongming.zalo, original.company.zalo);
  assert.equal(dongming.partner, original.documentSettings!.partner!.name);
  assert.equal(dongming.partnerAddress, original.documentSettings!.partner!.address);
  assert.ok(['zh', 'vi', 'en', 'es', 'de', 'fr'].includes(dongming.language));
  assert.ok(dongming.defaults);
  assert.equal(dongming.contact, profiles.dongming.contact);
  assert.equal(dongming.phone, profiles.dongming.phone);
  assert.equal(dongming.email, profiles.dongming.email);
  assert.equal(dongming.nameVi, '');
  assert.equal(dongming.addressVi, '');
  const order = createOrder(upgraded.templates[0], upgraded, 'dongming');
  const fields = translationFields(order, 'vi');
  assert.equal(fields.find(f => f.id === 'company/partner')?.fixed, undefined);
  assert.equal(fields.find(f => f.id === 'company/partnerAddress')?.fixed, undefined);
});

test('upgrade keeps every old field and every order, and running it twice changes nothing', () => {
  const data = oldWorkspace(); const original = structuredClone(data);
  const upgraded = upgradeCompanies(data);
  const {companies: _companies, ...rest} = upgraded;
  assert.deepEqual(rest, original);
  assert.equal(upgraded.quotes.length, original.quotes.length);
  assert.deepEqual(upgradeCompanies(upgraded), upgraded);
  assert.deepEqual(upgradeCompanies(structuredClone(upgraded)), upgraded);
});

test('each order belongs to its company id, else its old seller, and legacy quotes belong to dongming', () => {
  const upgraded = upgradeCompanies(oldWorkspace());
  const owner = Object.fromEntries(upgraded.quotes.map(q => [q.id, orderCompanyId(q)]));
  assert.deepEqual(owner, {'legacy-quote': 'dongming', 'order-freeze': 'dongming', 'order-huawang': 'dongming'});
  const assigned = {...storedOrder(), companyId: 'company-new'};
  assigned.doc!.seller = 'huawang';
  assert.equal(orderCompanyId(assigned), 'company-new');
  const legacy = seed().quotes[0];
  assert.equal(orderCompanyId(legacy), 'dongming');
});

test('workspace data saved before seller profiles existed still upgrades from the company', () => {
  const data = oldWorkspace(); delete data.documentSettings;
  const upgraded = upgradeCompanies(data);
  assert.deepEqual(upgraded.companies!.map(c => c.id), ['dongming']);
  assert.equal(upgraded.companies![0].name, data.company.name);
  assert.equal(upgraded.companies![0].partner, data.company.partner);
  assert.equal(upgraded.companies![0].partnerAddress, data.company.partnerAddress);
  assert.equal(upgraded.companies![0].nameVi, '');
  assert.equal(upgraded.documentSettings, undefined);
  assert.deepEqual(upgradeCompanies(upgraded), upgraded);
});

test('company profiles that already exist are left alone', () => {
  const upgraded = upgradeCompanies(oldWorkspace());
  upgraded.companies!.push({...structuredClone(upgraded.companies![0]), id: 'company-new', name: '虚构机械有限公司', nameVi: '', addressVi: ''});
  upgraded.companies![0].disabled = true;
  assert.deepEqual(upgradeCompanies(upgraded), upgraded);
});

function splitWorkspace(): Data {
  const data = oldWorkspace();
  const [dongming] = upgradeCompanies(data).companies!;
  const huawang = {...newCompany(), id: 'huawang', name: data.company.partner, address: data.company.partnerAddress,
    registration: 'VN-TEST-0001', bank: data.documentSettings!.profiles.huawang.bank};
  data.companies = [{...dongming, partner: '  ', partnerAddress: ''}, huawang,
    {...newCompany(), id: 'company-new', name: '虚构机械有限公司'}];
  data.quotes.find(q => q.doc?.seller === 'huawang')!.companyId = 'huawang';
  return data;
}

test('split profiles merge only their local contact details and leave workspace snapshots valid', () => {
  const data = splitWorkspace();
  const original = structuredClone(data);
  const [dongming, huawang, unrelated] = original.companies!;
  const merged = upgradeCompanies(data);
  assert.deepEqual(data, original);
  assert.deepEqual(merged, {...original, companies: [
    {...dongming, partner: huawang.name, partnerAddress: huawang.address},
    unrelated,
  ]});
  assert.ok(merged.quotes.every(q => orderCompanyId(q) === 'dongming'));
  assert.equal(upgradeCompanies(merged), merged);
  assert.doesNotThrow(() => validateData(data), 'a cached page may still save two profiles');
  assert.doesNotThrow(() => validateData(merged), 'legacy seller snapshots and owners still save');
  const upgraded = upgradeCompanyWorkspace(data);
  assert.equal(findCompany(upgraded, 'huawang')?.id, 'dongming');
  const orderFromHuawang = createOrder(upgraded.templates[0], upgraded, findCompany(upgraded, 'huawang')!.id);
  assert.doesNotThrow(() => validateData({...upgraded, quotes: [...upgraded.quotes, orderFromHuawang]}));
  const invalid = structuredClone(merged);
  invalid.quotes.find(q => q.doc?.seller === 'huawang')!.doc!.seller = 'company-missing';
  assert.throws(() => validateData(invalid), /卖方对应的公司资料不存在/);
});

test('a lone Huawang profile migrates cleanly to dongming and supports selection and order creation', () => {
  const data = splitWorkspace();
  const [, huawang] = data.companies!;
  data.companies = [huawang];
  data.companyTemplates = [{
    ...upgradeCompanyWorkspace(oldWorkspace()).companyTemplates![0],
    id: 'standard/huawang',
    companyId: 'huawang',
  }];
  huawang.defaultTemplateId = 'standard/huawang';
  const upgraded = upgradeCompanyWorkspace(data);
  assert.equal(upgraded.companies!.length, 1);
  assert.equal(upgraded.companies![0].id, 'dongming');
  assert.equal(findCompany(upgraded, 'huawang')?.id, 'dongming');
  const newOrder = createOrder(upgraded.templates[0], upgraded, 'huawang');
  assert.equal(newOrder.companyId, 'dongming');
  assert.doesNotThrow(() => validateData({...upgraded, quotes: [...upgraded.quotes, newOrder]}));
});

test('an empty workspace stays empty even after repeated upgrades', () => {
  const data = initialWorkspace();
  assert.throws(() => createOrder(data.templates[0], data), /请先新建公司资料/);
  assert.equal(upgradeCompanies(data), data);
  data.company.name = '历史名称';
  assert.equal(upgradeCompanies(data), data);
  delete data.companies;
  assert.equal(upgradeCompanies(data).companies![0].name, '历史名称');
  data.company.name = ' ';
  const empty = upgradeCompanies(data);
  assert.deepEqual(empty.companies, []);
  assert.equal(upgradeCompanies(empty), empty);
  data.quotes = seed().quotes;
  assert.equal(upgradeCompanies(data).companies!.length, 1);
});
