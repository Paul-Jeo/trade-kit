// Decision of 2026-11-16 (main session), corrected after the second review: when the old settings
// hold no bank account or registration number for a Dongming, the upgrade takes each from its
// latest order that has one.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {type BankInfo, type Data} from './domain.ts';
import {seed} from './seed.fixture.ts';
import {createOrder, defaultDocumentSettings} from './documents.ts';
import {upgradeCompanies} from './companies.ts';

const account = (n: string): BankInfo => ({beneficiary: `TEST CO ${n}`, account: `0000 ${n}`, bank: 'EXAMPLE BANK', swift: 'EXAMPLEX', bankAddress: `${n} EXAMPLE ROAD`});
// Old workspace data: settings for both sellers, orders saved without an owner.
function oldData(): Data {
 const d = seed(); d.quotes = []; d.documentSettings = defaultDocumentSettings(d.company);
 const order = (seller: 'dongming' | 'huawang', n: string, updated: string) => {
  const q = createOrder(d.templates[0], d); delete q.companyId;
  q.doc!.seller = seller; q.doc!.sellerRegistration = `REG-${n}`; q.doc!.bank = account(n); q.updated = updated;
  return q;
 };
 d.quotes = [order('dongming', '2', '2026-11-02T00:00:00.000Z'), order('dongming', '3', '2026-11-03T00:00:00.000Z'), order('dongming', '1', '2026-11-01T00:00:00.000Z'), order('huawang', '4', '2026-11-04T00:00:00.000Z')];
 return d;
}
const company = (d: Data, id: string) => upgradeCompanies(d).companies!.find(c => c.id === id)!;

test('empty settings take the bank account and registration of the latest order that has them', () => {
 const d = oldData(); const original = structuredClone(d);
 const dongming = company(d, 'dongming');
 assert.equal(dongming.registration, 'REG-3');
 assert.deepEqual(dongming.bank, account('3'));
 assert.deepEqual(d, original, 'the old settings and orders are not changed');
});

test('values already in settings are kept', () => {
 const d = oldData();
 d.documentSettings!.profiles.dongming.registration = '91000000TEST00001X';
 d.documentSettings!.profiles.dongming.bank = {...account('9'), beneficiary: '', swift: ''};
 const dongming = company(d, 'dongming');
 assert.equal(dongming.registration, '91000000TEST00001X');
 assert.deepEqual(dongming.bank, {...account('9'), beneficiary: '', swift: ''}, 'a partly filled account is not mixed with an order');
});

test('Huawang orders and settings do not fill an empty Dongming bank account or registration', () => {
 const d = oldData();
 d.quotes = d.quotes.filter(q => q.doc!.seller === 'huawang');
 d.documentSettings!.profiles.huawang.bank = account('5');
 d.documentSettings!.profiles.huawang.registration = 'REG-5';
 const dongming = company(d, 'dongming');
 assert.equal(dongming.registration, '');
 assert.deepEqual(dongming.bank, {beneficiary: '', account: '', bank: '', swift: '', bankAddress: ''});
});

test('an empty latest order is skipped; bank account and registration each look further back on their own', () => {
 const d = oldData();
 const newest = d.quotes.find(q => q.updated.startsWith('2026-11-03'))!;
 newest.doc!.sellerRegistration = ' ';
 newest.doc!.bank = {beneficiary: '', account: '', bank: '', swift: '', bankAddress: ''};
 const middle = d.quotes.find(q => q.updated.startsWith('2026-11-02'))!;
 middle.doc!.sellerRegistration = '';
 const dongming = company(d, 'dongming');
 assert.deepEqual(dongming.bank, account('2'), 'the account comes from the newest order that has one');
 assert.equal(dongming.registration, 'REG-1', 'the registration looks further back on its own');
});
