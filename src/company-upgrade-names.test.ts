// Review fix F3: an old seller saved without a name must not produce a profile that
// blocks saving every company.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {type Data} from './domain.ts';
import {seed} from './seed.fixture.ts';
import {createOrder, defaultDocumentSettings} from './documents.ts';
import {companiesOf, newCompany, saveCompany, upgradeCompanies, updateCompany} from './companies.ts';
import {validateData} from '../server/validation.ts';

// An order saved before company profiles existed: no owner, only the old seller code.
function oldOrder(d: Data, seller: 'dongming' | 'huawang') {
 const q = createOrder(d.templates[0], d); delete q.companyId; q.doc!.seller = seller; return q;
}
// Old workspace data whose second seller was never given a name.
function oldData(withHuawangOrder: boolean): Data {
 const d = seed(); d.quotes = []; d.documentSettings = defaultDocumentSettings(d.company);
 if (withHuawangOrder) d.quotes.push(oldOrder(d, 'huawang'));
 d.documentSettings.profiles.huawang.name = '  ';
 return d;
}

test('an unnamed Huawang gets no separate profile; the old data is left as it was', () => {
 const d = oldData(false); const original = structuredClone(d);
 const upgraded = upgradeCompanies(d);
 assert.deepEqual(upgraded.companies!.map(c => c.id), ['dongming']);
 assert.deepEqual(d, original);
 assert.equal(upgraded.documentSettings!.profiles.huawang.name, '  ', 'the stored settings keep the empty name');
 assert.deepEqual(upgradeCompanies(upgraded), upgraded);
});

test('the original seller gets a neutral name when the old name is empty, even without orders', () => {
 for (const withOrder of [false, true]) {
  const data = oldData(withOrder);
  data.documentSettings!.profiles.dongming.name = ' ';
  assert.deepEqual(companiesOf(data).map(c => [c.id, c.name]), [['dongming', '原卖方']]);
  assert.equal(upgradeCompanies(data).documentSettings!.profiles.dongming.name, ' ');
 }
});

test('saving any one company is not blocked by another unnamed old seller', () => {
 for (const withOrder of [false, true]) {
  const d = oldData(withOrder);
  const edited = updateCompany(d, 'dongming', p => { p.phone = '+00 2222 3333'; });
  assert.doesNotThrow(() => validateData(edited), `with huawang order: ${withOrder}`);
  const added = saveCompany(d, {...newCompany(), name: '虚构机械有限公司'});
  assert.doesNotThrow(() => validateData(added));
 }
});
