import {test} from 'node:test';
import assert from 'node:assert/strict';
import {initialWorkspace} from './domain.ts';
import {edit, lookup, restore, upsert} from './glossary.ts';
import {validateData} from '../server/validation.ts';

for (const scope of ['term', 'product', 'customer'] as const) {
  test(scope + ' translations keep numbers on write, restore, lookup and workspace save', () => {
    const productId = scope === 'product' ? 'p' : undefined;
    const customerId = scope === 'customer' ? 'c' : undefined;
    const value = {scope, productId, customerId, source:'二〇二六年', language:'en', text:'2026', origin:'manual'} as const;
    const data = upsert(initialWorkspace(), value);
    const entry = data.glossary![0];
    const find = () => lookup(data, value.source, 'en', productId, customerId);
    assert.equal(find(), entry);
    assert.doesNotThrow(() => validateData(data));
    assert.throws(() => upsert(data, {...value, text:'6'}), /数字要和原文一致/);
    assert.throws(() => edit(data, entry.id, '6'), /数字要和原文一致/);
    entry.history.push({at:entry.updated, text:'6', origin:'manual'});
    assert.throws(() => restore(data, entry.id, 0), /数字要和原文一致/);
    entry.text = '6';
    assert.equal(find(), undefined);
    assert.throws(() => validateData(data), /数字要和原文一致/);
    entry.text = ' ';
    assert.equal(find(), undefined);
    assert.doesNotThrow(() => validateData(data));
  });
}
