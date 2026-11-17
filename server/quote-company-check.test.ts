// Review fix F2: saving one order checks its seller and owner against the saved companies.
import test from 'node:test';
import assert from 'node:assert/strict';
import {Store, quoteHash} from './store.ts';
import {seed, type Quote} from '../src/domain.ts';
import {createOrder} from '../src/documents.ts';
import {newCompany, saveCompany, upgradeCompanies} from '../src/companies.ts';

// A stand-in database holding one saved order and the workspace company list.
function database(old: Quote, companies: unknown) {
 const data = seed(); const writes: string[] = [];
 const client = {query: async (sql: string) => {
  if (sql.startsWith('SELECT revision,data')) return {rows: [{revision: 5, companies}]};
  if (sql.startsWith('SELECT (r.data')) return {rows: [{quote: old}]};
  if (sql.startsWith('SELECT data FROM template_versions')) return {rowCount: 1, rows: [{data: data.templates[0]}]};
  if (sql.startsWith('INSERT INTO quote_revisions')) { writes.push('revision'); return {rows: []}; }
  if (sql.startsWith('SELECT content_hash')) return {rows: [{content_hash: (client as any).hash}]};
  if (sql.startsWith('UPDATE quote_heads') || sql.startsWith('UPDATE workspace_state')) { writes.push(sql.split(' ')[1]); return {rows: []}; }
  throw new Error('Unexpected query: ' + sql);
 }};
 const store = Object.create(Store.prototype) as Store;
 store.migrate = async () => {};
 store.transaction = async fn => fn(client as any);
 return {store, client, writes};
}
function edited(q: Quote, change: (x: Quote) => void) { const next = structuredClone(q); change(next); next.revision++; return next; }

test('one order cannot be saved with a seller or owner that is not a saved company', async () => {
 const data = saveCompany(upgradeCompanies(seed()), {...newCompany(), id: 'company-new', name: '虚构机械有限公司'});
 const q = createOrder(data.templates[0], data, 'company-new');
 for (const change of [(x: Quote) => { x.doc!.seller = 'company-missing'; }, (x: Quote) => { x.companyId = 'company-missing'; }]) {
  const next = edited(q, change); const {store, writes} = database(q, data.companies);
  await assert.rejects(store.patchQuote(q.id, q.revision, next, 'admin'), {status: 400, message: /公司资料不存在/});
  assert.deepEqual(writes, [], 'nothing is written');
 }
});

test('a real new company saves; data without saved companies accepts only the two original sellers', async () => {
 const data = saveCompany(upgradeCompanies(seed()), {...newCompany(), id: 'company-new', name: '虚构机械有限公司'});
 const q = createOrder(data.templates[0], data, 'company-new');
 const next = edited(q, x => { x.customer = '虚构买方'; });
 const db = database(q, data.companies); (db.client as any).hash = quoteHash(next);
 assert.deepEqual((await db.store.patchQuote(q.id, q.revision, next, 'admin')).quote, next);
 assert.deepEqual(db.writes, ['revision', 'quote_heads', 'workspace_state']);

 // Older workspace data: no `companies` yet, so the original two sellers are the companies.
 const old = createOrder(data.templates[0], data, 'huawang'); delete old.companyId;
 const oldNext = edited(old, x => { x.customer = '虚构买方'; });
 const legacy = database(old, null); (legacy.client as any).hash = quoteHash(oldNext);
 await legacy.store.patchQuote(old.id, old.revision, oldNext, 'admin');
 const moved = edited(old, x => { x.doc!.seller = 'company-new'; });
 await assert.rejects(database(old, null).store.patchQuote(old.id, old.revision, moved, 'admin'), /卖方对应的公司资料不存在/);
});
