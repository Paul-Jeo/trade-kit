import {test} from 'node:test';
import assert from 'node:assert/strict';
import {scheme, totals} from '../domain.ts';
import {applyWriteBack, choosePrintImages, create, diffForWriteBack, disable, duplicate, mergeBlock, pickIntoOrder, restore, splitBlock, update} from '../product-library.ts';

const fixture = () => create({
  name: '钻机', model: 'A1', unit: '台', price: '1500',
  images: Array.from({length: 51}, (_, i) => i.toString(16).padStart(64, '0')),
  params: [{id: 'depth', name: '深度', value: '200m'}, {id: 'power', name: '功率', value: '60kW'}],
});

test('stores 51 images and lets each order row choose up to three to print', () => {
  const library = fixture();
  const [row] = pickIntoOrder(library);
  assert.equal(library.images.length, 51);
  assert.deepEqual(row.images, library.images);
  assert.deepEqual(row.printImages, library.images.slice(0, 1));
  const [first, second, third, fourth] = library.images;
  assert.deepEqual(choosePrintImages(library.images, [fourth, fourth, 'missing', third, second, first]), [fourth, third, second]);
  assert.deepEqual(choosePrintImages(library.images, []), []);
});

test('the library, order row, and selection snapshot are independent copies', () => {
  const library = fixture();
  const [row] = pickIntoOrder(library);
  row.params![0].value = '300m';
  row.images!.pop();
  assert.equal(library.params[0].value, '200m');
  assert.equal(library.images.length, 51);
  assert.equal(row.picked!.snapshot.params[0].value, '200m');
  assert.equal(row.picked!.snapshot.images.length, 51);

  const newer = update(library, {price: '1600'});
  newer.params[1].value = '90kW';
  assert.equal(row.params![1].value, '60kW');
  assert.equal(library.params[1].value, '60kW');
  assert.equal(row.price, '1500');
  assert.equal(newer.version, 2);
});

test('saving an edited parameter preserves the newer library price, including on a subsequent save', () => {
  const library = fixture();
  const [row] = pickIntoOrder(library);
  const newer = update(library, {price: '1600'});
  row.params![0].value = '300m';
  assert.deepEqual(diffForWriteBack(row, newer).map(({field, conflict}) => [field, conflict]), [['params', false]]);
  const saved = applyWriteBack(row, newer, ['params', 'price']);
  assert.equal(saved.library.price, '1600');
  assert.equal(saved.library.params[0].value, '300m');
  assert.equal(saved.product.price, '1500');
  assert.equal(saved.product.picked!.version, 3);
  assert.deepEqual(diffForWriteBack(saved.product, saved.library), []);
  const latest = update(saved.library, {price: '1700'});
  assert.equal(diffForWriteBack({...saved.product, price: '1550'}, latest)[0].conflict, true);
});

test('only confirmed changes are saved and conflicts need separate approval', () => {
  const original = fixture();
  const [picked] = pickIntoOrder(original);
  const row = {...picked, price: '1550', name: '订单名称', unit: '件'};
  const library = update(original, {price: '1600'});
  assert.deepEqual(diffForWriteBack(row, library).map(({field, conflict}) => [field, conflict]),
    [['name', false], ['unit', false], ['price', true]]);
  const saved = applyWriteBack(row, library, ['name', 'price']);
  assert.equal(saved.library.name, '订单名称');
  assert.equal(saved.library.unit, original.unit);
  assert.equal(saved.library.price, '1600');
  const approved = applyWriteBack(row, library, ['price'], ['price']);
  assert.equal(approved.library.price, '1550');
  assert.equal(approved.library.name, original.name);
});

test('variants share a block and group but their quantities and prices are totaled independently', () => {
  const library = update(fixture(), {variants: [
    {id: 'six', label: '6″', price: '1000'},
    {id: 'seven', label: '7″', price: '1500', params: [{id: 'depth', name: '深度', value: '240m'}]},
  ]});
  const rows = pickIntoOrder(library);
  assert.equal(rows.length, 2);
  assert.ok(rows[0].block?.id);
  assert.ok(rows[0].variantOf);
  assert.equal(rows[0].block?.id, rows[1].block?.id);
  assert.equal(rows[0].variantOf, rows[1].variantOf);
  assert.notEqual(rows[0].variantOf, pickIntoOrder(library)[0].variantOf);
  assert.deepEqual(rows.map(row => [row.spec, row.price, row.params!.map(param => param.value)]),
    [['6″', '1000', ['200m', '60kW']], ['7″', '1500', ['240m', '60kW']]]);
  rows[0].quantity = '2';
  rows[1].quantity = '3';
  assert.equal(totals({...scheme(), products: rows}, 'USD').total.toString(), '6500');

  rows[1].price = '1700';
  rows[1].params![1].value = '65kW';
  const saved = applyWriteBack(rows[1], library, ['price', 'params']);
  assert.equal(saved.library.price, '1500');
  assert.equal(saved.library.variants![0].price, '1000');
  assert.equal(saved.library.variants![1].price, '1700');
  assert.equal(saved.library.params[1].value, '60kW');
  assert.deepEqual(saved.library.variants![1].params, rows[1].params);
});

test('blocks merge adjacent rows and split without changing the chosen products', () => {
  const library = fixture();
  const rows = [...pickIntoOrder(library), ...pickIntoOrder(library), ...pickIntoOrder(library)];
  assert.throws(() => mergeBlock(rows, [rows[0].id, rows[2].id]), /相邻/);
  const merged = mergeBlock(rows, [rows[0].id, rows[1].id], '共用图片');
  assert.deepEqual(merged[0].block, merged[1].block);
  assert.equal(merged[0].block?.title, '共用图片');
  assert.equal(merged[2], rows[2]);
  assert.deepEqual(splitBlock(merged, merged[0].block!.id), rows);
});

test('disabling a library product preserves existing rows and copying starts a new version history', () => {
  const library = fixture();
  const [row] = pickIntoOrder(library);
  const disabled = disable(library);
  assert.equal(disabled.version, 2);
  assert.throws(() => pickIntoOrder(disabled), /已停用/);
  assert.equal(row.name, library.name);
  const restored = restore(disabled);
  assert.equal(restored.version, 3);
  assert.equal(restored.id, library.id);
  assert.equal(pickIntoOrder(restored).length, 1);
  const copy = duplicate(disabled, '钻机 B');
  assert.notEqual(copy.id, library.id);
  assert.equal(copy.version, 1);
  assert.equal(copy.disabled, false);
  copy.params[0].value = '240m';
  assert.equal(library.params[0].value, '200m');
});
