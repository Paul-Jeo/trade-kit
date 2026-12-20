import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seed} from '../seed.fixture.ts';
import {copyOrder, createOrder} from '../documents.ts';
import {newCompany, sealCompanyId, sealForDocument} from '../companies.ts';

const companies = [
  {...newCompany(), id: 'dongming', name: 'Seller A', seal: 'seal-A'},
  {...newCompany(), id: 'seller-b', name: 'Seller B', seal: 'seal-B'},
];
for (const [name, owner, seller, printed, expected] of [
  ['new order', 'seller-b', 'seller-b', ' Seller B ', 'seller-b'],
  ['old Dongming order with no owner', undefined, 'dongming', 'Seller A', 'dongming'],
  ['old Huawang order with no owner', undefined, 'huawang', 'Seller A', ''],
  ['Huawang owner with Dongming seller', 'huawang', 'dongming', 'Seller A', ''],
  ['Dongming owner with Huawang seller', 'dongming', 'huawang', 'Seller A', ''],
  ['matching ids with a different printed name', 'dongming', 'dongming', 'Another Seller', ''],
] as const) {
  test(`seal company: ${name}`, () => {
    const data = seed(), q = createOrder(data.templates[0], data);
    q.companyId = owner; q.doc!.seller = seller; q.company.name = printed;
    assert.equal(sealCompanyId(q, companies), expected);
    assert.equal(sealForDocument(q, companies, 'proforma'), companies.find(c => c.id === expected)?.seal ?? '');
    assert.equal(sealForDocument(q, companies, 'quotation'), '');
  });
}

test('copying resets the stamp preference and leaves the original order unchanged', () => {
  const data = seed(), q = createOrder(data.templates[0], data);
  q.doc!.stamp = false;
  assert.equal(copyOrder(q, data).doc!.stamp, undefined);
  assert.equal(q.doc!.stamp, false);
});
