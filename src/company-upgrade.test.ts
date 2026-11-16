// Locked by phase 001 (T005). Upgrading workspace data saved before company profiles
// existed changes the shape of real data, so this acceptance test came first.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {seed, type Data, type Quote} from './domain.ts';
import {companyVietnamese} from './company-vietnamese.ts';
import {upgradeCompanies, orderCompanyId} from './companies.ts';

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
        bank: {beneficiary: 'TEST GLASS CO LTD', account: '0000 1111 2222 3333', bank: 'EXAMPLE BANK', swift: 'EXAMPLEX', bankAddress: '1 EXAMPLE ROAD'}},
      huawang: {name: data.company.partner, address: data.company.partnerAddress, contact: '', phone: '', email: '', registration: 'VN-TEST-0001',
        bank: {beneficiary: 'TEST TRADING LLC', account: '9999 8888', bank: 'EXAMPLE VN BANK', swift: 'EXAMPLEV', bankAddress: '2 EXAMPLE STREET'}},
    },
  };
  return data;
}

test('old workspace data gains two company profiles keyed by the old seller codes', () => {
  const data = oldWorkspace(); const original = structuredClone(data);
  const upgraded = upgradeCompanies(data);
  assert.deepEqual(data, original, 'the input is not modified');
  assert.deepEqual(upgraded.companies!.map(c => c.id), ['dongming', 'huawang']);
  const [dongming, huawang] = upgraded.companies!;
  const profiles = original.documentSettings!.profiles;
  for (const [company, profile] of [[dongming, profiles.dongming], [huawang, profiles.huawang]] as const) {
    assert.equal(company.name, profile.name);
    assert.equal(company.address, profile.address);
    assert.equal(company.registration, profile.registration);
    assert.deepEqual(company.bank, profile.bank);
    assert.equal(company.nameEn, '');
    assert.equal(company.addressEn, '');
    assert.equal(company.disabled, false);
    assert.equal(company.layout, 'dongming');
    assert.equal(company.accent, '#1E5D57');
    assert.equal(company.zalo, original.company.zalo);
    assert.equal(company.partner, original.documentSettings!.partner!.name);
    assert.equal(company.partnerAddress, original.documentSettings!.partner!.address);
    assert.ok(['zh', 'vi', 'en', 'es', 'de', 'fr'].includes(company.language));
    assert.ok(company.defaults);
  }
  assert.equal(dongming.contact, profiles.dongming.contact);
  assert.equal(dongming.phone, profiles.dongming.phone);
  assert.equal(dongming.email, profiles.dongming.email);
  // Confirmed Vietnamese names and addresses are copied verbatim.
  assert.equal(dongming.nameVi, companyVietnamese.name);
  assert.equal(dongming.addressVi, companyVietnamese.address);
  assert.equal(huawang.nameVi, companyVietnamese.partner);
  assert.equal(huawang.addressVi, companyVietnamese.partnerAddress);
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
  assert.deepEqual(owner, {'legacy-quote': 'dongming', 'order-freeze': 'dongming', 'order-huawang': 'huawang'});
  const assigned = {...storedOrder(), companyId: 'company-new'};
  assert.equal(orderCompanyId(assigned), 'company-new');
  const legacy = seed().quotes[0];
  assert.equal(orderCompanyId(legacy), 'dongming');
});

test('workspace data saved before seller profiles existed still upgrades from the company', () => {
  const data = oldWorkspace(); delete data.documentSettings;
  const upgraded = upgradeCompanies(data);
  assert.deepEqual(upgraded.companies!.map(c => c.id), ['dongming', 'huawang']);
  assert.equal(upgraded.companies![0].name, data.company.name);
  assert.equal(upgraded.companies![1].name, data.company.partner);
  assert.equal(upgraded.companies![0].nameVi, companyVietnamese.name);
  assert.equal(upgraded.companies![1].nameVi, companyVietnamese.partner);
  assert.equal(upgraded.documentSettings, undefined);
  assert.deepEqual(upgradeCompanies(upgraded), upgraded);
});

test('company profiles that already exist are left alone', () => {
  const upgraded = upgradeCompanies(oldWorkspace());
  upgraded.companies!.push({...structuredClone(upgraded.companies![0]), id: 'company-new', name: '虚构机械有限公司', nameVi: '', addressVi: ''});
  upgraded.companies![0].disabled = true;
  assert.deepEqual(upgradeCompanies(upgraded), upgraded);
});
