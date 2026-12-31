import assert from 'node:assert/strict';
import {test} from 'node:test';
import {type Quote} from '../domain.ts';
import {seed} from '../seed.fixture.ts';
import {copyOrder, createOrder} from '../documents.ts';
import {changedFields, create, disable, findSameName, ordersOf, pickIntoOrder, restore, unlink, update, writeBack} from '../customers.ts';

const customer = () => create({name: 'ACME Trading', address: '买方路 12 号', contact: 'Buyer', phone: '123',
  registration: 'TX-10', email: 'buyer@example.invalid', note: '内部备注', language: 'es', currency: 'EUR'});
const order = () => { const data = seed(); return createOrder(data.templates[0], data); };

test('customer names ignore case and half-width and full-width spaces', () => {
  const buyer = customer();
  assert.equal(findSameName([buyer], '  acMe　tra ding '), buyer);
  assert.equal(findSameName([buyer], 'Acme Exports'), undefined);
});

test('picking copies only the buyer fields and defaults and keeps an independent snapshot', () => {
  const source = order();
  const buyer = customer();
  const {order: picked, currencyKept} = pickIntoOrder(source, buyer);
  assert.equal(currencyKept, false);
  assert.deepEqual([picked.customer, picked.doc!.buyerAddress, picked.customerContact, picked.phone, picked.doc!.buyerRegistration, picked.doc!.buyerEmail],
    [buyer.name, buyer.address, buyer.contact, buyer.phone, buyer.registration, buyer.email]);
  assert.equal(picked.currency, 'EUR');
  assert.equal(picked.doc!.language, 'es');
  assert.deepEqual(picked.doc!.customerPick, {customerId: buyer.id, version: 1,
    fields: {name: buyer.name, address: buyer.address, contact: buyer.contact, phone: buyer.phone, registration: buyer.registration, email: buyer.email}});
  assert.ok(!JSON.stringify(picked).includes(buyer.note));
  assert.equal(source.doc!.customerPick, undefined);
  assert.equal(pickIntoOrder(picked, update(buyer, {language: undefined, email: ''})).order.doc!.buyerEmail, undefined);
  assert.equal(pickIntoOrder(picked, update(buyer, {language: undefined})).order.doc!.language, undefined);
});

test('picking preserves the currency with any entered amount or an explicit keep choice', () => {
  const buyer = customer();
  const priceChanges: ((q: Quote) => void)[] = [
    q => { q.schemes[0].products[0].price = '0'; },
    q => { q.schemes[0].fees.push({id: 'fee', name: '运费', amount: '12'}); },
    q => { q.schemes[0].discount = '5'; },
    q => { q.schemes[0].freight = '5'; },
    q => { q.schemes[0].insurance = '5'; },
  ];
  for (const change of priceChanges) {
    const source = {...order(), currency: 'USD'};
    change(source);
    const picked = pickIntoOrder(source, buyer, {keepCurrency: false});
    assert.equal(picked.currencyKept, true);
    assert.equal(picked.order.currency, 'USD');
  }
  const source = {...order(), currency: 'USD'};
  assert.equal(pickIntoOrder(source, buyer, {keepCurrency: true}).currencyKept, true);
  assert.equal(pickIntoOrder(source, update(buyer, {currency: undefined})).order.currency, 'USD');
});

test('write-back saves only selected changes and keeps conflict detection for pending fields', () => {
  const buyer = customer();
  const q = pickIntoOrder(order(), buyer).order;
  q.customer = 'Order buyer';
  q.doc!.buyerAddress = '订单地址';
  q.phone = '789';
  assert.deepEqual(changedFields(q), ['name', 'address', 'phone']);
  const concurrent = update(buyer, {address: '客户库地址', contact: 'New contact'});
  const blocked = writeBack(concurrent, q, ['name', 'address']);
  assert.deepEqual(blocked, {customer: concurrent, order: q, conflicts: ['address']});
  const first = writeBack(concurrent, q, ['name', 'registration']);
  assert.deepEqual(first.customer, {...concurrent, name: 'Order buyer', version: 3, updated: first.customer.updated});
  assert.deepEqual(changedFields(first.order), ['address', 'phone']);
  assert.deepEqual(writeBack(first.customer, first.order, ['address']).conflicts, ['address']);
  const next = writeBack(first.customer, first.order, ['address'], ['address']);
  assert.equal(next.customer.address, '订单地址');
  assert.equal(next.customer.phone, buyer.phone);
  assert.deepEqual(changedFields(next.order), ['phone']);
  assert.throws(() => writeBack(customer(), q, ['name']), /关联/);
});

test('disabled customers retain existing order links and can be restored or unlinked', () => {
  const data = seed();
  const buyer = customer();
  const picked = pickIntoOrder(order(), buyer).order;
  const copy = copyOrder(picked, data);
  const detached = unlink(copy);
  const inactive = disable(buyer);
  assert.throws(() => pickIntoOrder(order(), inactive), /停用/);
  const active = restore(inactive);
  assert.equal(active.id, buyer.id);
  assert.equal(active.version, 3);
  assert.equal(active.disabled, false);
  assert.equal(detached.customer, picked.customer);
  assert.equal(detached.doc!.buyerAddress, picked.doc!.buyerAddress);
  assert.equal(detached.doc!.customerPick, undefined);
  assert.deepEqual(ordersOf({...data, quotes: [...data.quotes, picked, detached]}, inactive.id), [picked]);
  assert.deepEqual(ordersOf({...data, quotes: [copy]}, active.id), [copy]);
});
