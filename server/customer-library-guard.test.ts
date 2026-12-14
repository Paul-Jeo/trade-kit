import assert from 'node:assert/strict';
import {test} from 'node:test';
import {seed, type Quote} from '../src/domain.ts';
import {createOrder, docTypes} from '../src/documents.ts';
import {create, pickIntoOrder} from '../src/customers.ts';
import {translationFields, translationLanguages} from '../src/localization.ts';
import {fakeLocalization, readJson, sha256} from '../tests/freeze/helpers.ts';
import {buildRenderInput} from './render-input.ts';
import {validateData} from './validation.ts';
import {store} from './store.ts';

test('legacy workspace validates without customer data or an order language', () => {
  const data = seed();
  const order = createOrder(data.templates[0], data);
  data.quotes.push(order);
  assert.ok(!('customers' in data));
  assert.ok(!('customerPick' in order.doc!) && !('language' in order.doc!));
  assert.equal(validateData(JSON.parse(JSON.stringify(data))).quotes.length, data.quotes.length);
});

const buyer = () => create({name: 'Example Buyer', address: '买方路 12 号', contact: '', phone: '',
  registration: '', email: '', note: '', language: 'es', currency: 'EUR'});

test('workspace validation accepts customer data and rejects malformed customers or links', () => {
  const data = seed();
  const customer = buyer();
  const order = pickIntoOrder(createOrder(data.templates[0], data), customer).order;
  const workspace = {...data, customers: [customer], quotes: [order]};
  assert.equal(validateData(workspace), workspace);
  assert.throws(() => validateData({...workspace, customers: [customer, customer]}), /重复/);
  for (const patch of [{name: '　 '}, {address: '字'.repeat(30001)}, {language: 'it'},
    {currency: 'GBP'}, {currency: 'toString'}, {disabled: 'false'}, {version: 0}]) {
    assert.throws(() => validateData({...workspace, customers: [{...customer, ...patch}]}), {status: 400});
  }
  const checkDoc = (patch: Record<string, unknown>) =>
    validateData({...workspace, quotes: [{...order, doc: {...order.doc, ...patch}}]});
  const pick = order.doc!.customerPick!;
  for (const customerPick of [null, {...pick, customerId: ''}, {...pick, version: 0},
    {...pick, fields: {...pick.fields, email: 'private'}}, {...pick, fields: {...pick.fields, phone: undefined}}]) {
    assert.throws(() => checkDoc({customerPick}), {status: 400});
  }
  assert.throws(() => checkDoc({language: 'it'}), {status: 400});
});

test('a workspace save omitting customers preserves the saved library', async t => {
  const old = {...seed(), quotes: [], templates: []};
  let saved = old;
  let revision = 1;
  t.mock.method(store, 'migrate', async () => {});
  const client = {query: async (sql: string, values: unknown[]) => {
    if (sql.startsWith('SELECT revision,data')) return {rows: [{revision, data: saved}]};
    if (sql.startsWith('UPDATE workspace_state')) {
      revision = values[1] as number;
      saved = structuredClone(values[2] as typeof old);
    }
    return {rows: []};
  }};
  t.mock.method(store, 'transaction', async (fn: (db: typeof client) => Promise<unknown>) => fn(client));
  t.mock.method(store.pool, 'query', async () => ({rows: [{revision, data: saved}]}));
  const withCustomer = {...old, customers: [buyer()]};
  const initial = await store.save(revision, withCustomer, 'member');
  const legacy = await store.save(initial.revision, old, 'member');
  assert.deepEqual(legacy, {revision: 3, data: withCustomer});
  assert.deepEqual(await store.state(), legacy);
  const cleared = await store.save(legacy.revision, {...old, customers: []}, 'member');
  assert.deepEqual(cleared.data.customers, []);
});

test('unlinked orders keep the original translation fields and PDF inputs from before the customer library', () => {
  const {order, vi} = readJson('vietnamese-order.json') as {order: Quote; vi: Record<string, string>};
  // Hash the ordered fields and PDF inputs recorded before adding customer metadata.
  for (const language of translationLanguages) {
    const fields = translationFields(order, language).filter(f => !f.contractOnly);
    assert.deepEqual(fields.find(field => field.id === 'doc/buyerAddress'), {
      id: 'doc/buyerAddress', path: ['doc', 'buyerAddress'], source: '虚构国虚构市第一大街 1 号',
      context: '买方地址', mode: 'translate',
    });
    assert.equal(sha256(JSON.stringify(fields)), language === 'vi'
      ? '8049715d59ad73c1d20d555f687e4e73e2a1f6fdaf80fc9f134631e3c99fba34'
      : '514ea9704f58a976e9fab2dac201d56c02ea237723893c12f68ab50a102bf7d5', language);
  }
  const inputs = (localization?: ReturnType<typeof fakeLocalization>) =>
    docTypes.map(view => buildRenderInput(order, 'formal', localization, view));
  assert.equal(sha256(JSON.stringify(inputs())), '21a6706228007cb3926b277ecca226b5ce961fea23f6ef1962ba10e62e098f5e');
  assert.equal(sha256(JSON.stringify(inputs(fakeLocalization(order, vi)))), '0d88c586d041adfb7b3bc7adf7bdf11a0c6723f335778fbbe45c04289e22ef10');
});
