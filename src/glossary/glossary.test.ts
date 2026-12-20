import {test} from 'node:test';
import assert from 'node:assert/strict';
import {seed} from '../seed.fixture.ts';
import {edit, historyPage, lookup, restore, upsert} from '../glossary.ts';

const term = {source: '钻头', language: 'en', text: 'Bit', scope: 'term', origin: 'gemini'} as const;

test('lookup prefers the matching product and language before falling back to a shared term', () => {
  const initial = seed();
  assert.equal(lookup(initial, '钻头', 'en'), undefined);
  const shared = upsert(initial, term);
  const data = upsert(shared, {...term, scope: 'product', productId: 'A', text: 'Drill bit'});
  assert.equal(lookup(data, '钻头', 'en', 'A')?.text, 'Drill bit');
  assert.equal(lookup(data, '钻头', 'en', 'B')?.text, 'Bit');
  assert.equal(lookup(data, '钻头', 'en')?.text, 'Bit');
  assert.equal(lookup(data, '钻头', 'es', 'A'), undefined);
  assert.equal(initial.glossary, undefined);
  assert.equal(shared.glossaryRevision, 1);
  assert.equal(data.glossaryRevision, 2);
  assert.equal(upsert(data, term), data);
});

test('21 edits retain the first translation across pages and restoring appends a revision', () => {
  const firstTime = '2026-11-01T00:00:00.000Z';
  let data = upsert(seed(), term, firstTime);
  const id = data.glossary![0].id;
  assert.throws(() => edit(data, id, 'Bit 1'), /数字/);
  const tag = (n: number) => `Bit ${String.fromCharCode(64 + n)}`;
  for (let i = 1; i <= 21; i++) {
    data = edit(data, id, tag(i), `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`);
    assert.equal(data.glossaryRevision, i + 1);
    assert.equal(data.glossary![0].revision, i + 1);
  }
  const entry = data.glossary![0];
  assert.equal(historyPage(entry).items.length, 20);
  const oldest = historyPage(entry, 2);
  assert.deepEqual(oldest, {items: [{index: 0, text: 'Bit', origin: 'gemini', at: firstTime}], total: 21});
  assert.deepEqual(historyPage(entry, 3), {items: [], total: 21});

  const restored = restore(data, id, oldest.items[0].index, '2026-11-23T00:00:00.000Z');
  assert.equal(restored.glossaryRevision, 23);
  assert.equal(restored.glossary![0].revision, 23);
  assert.equal(restored.glossary![0].text, 'Bit');
  assert.equal(restored.glossary![0].origin, 'gemini');
  assert.equal(restored.glossary![0].history.length, 22);
  assert.equal(restored.glossary![0].history.at(-1)?.text, tag(21));
  assert.equal(entry.text, tag(21));
  assert.equal(entry.history.length, 21);
  assert.equal(restore(restored, id, 0).glossaryRevision, 24);
});

test('upsert updates the existing identity and keeps its previous text and origin', () => {
  const initial = upsert(seed(), term, '2026-11-01T00:00:00.000Z');
  const next = upsert(initial, {...term, text: 'Drill bit', origin: 'deepseek'}, '2026-11-02T00:00:00.000Z');
  assert.equal(next.glossary!.length, 1);
  assert.equal(next.glossary![0].id, initial.glossary![0].id);
  assert.equal(next.glossary![0].revision, 2);
  assert.deepEqual(next.glossary![0].history, [{text: 'Bit', origin: 'gemini', at: '2026-11-01T00:00:00.000Z'}]);
});
