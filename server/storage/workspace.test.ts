import assert from 'node:assert/strict';
import {test} from 'node:test';
import {initialWorkspace, type Data} from '../../src/domain.ts';
import {ApiError} from '../api-error.ts';
import {prepareWorkspaceSave} from './workspace.ts';

const legacy = initialWorkspace();
const current: Data = {
  ...legacy,
  crmLogs: [{id: 'log', customerId: 'c', customerName: '客户', time: '昨天', channel: '邮件',
    actionType: '跟进', summary: '已发样品', detail: '', owner: '李'}],
  customers: [{id: 'c', name: '客户', address: '', contact: '', phone: '', registration: '',
    email: '', note: '', disabled: false, version: 1, updated: ''}],
  productLibrary: [{id: 'p', name: '样品', model: '', unit: '', price: '', images: [], params: [],
    version: 1, disabled: false, updated: ''}],
  glossary: [{id: 'g', source: '样品', language: 'en', text: 'sample', scope: 'term',
    origin: 'manual', updated: '', revision: 1, history: []}],
  glossaryRevision: 1,
};

test('an older client omitting crmLogs preserves follow-up history and other shared data', () => {
  assert.deepEqual(prepareWorkspaceSave(legacy, current, 'member'), current);
  assert.equal(legacy.crmLogs, undefined);
});

test('an explicit empty log collection clears only logs', () => {
  const saved = prepareWorkspaceSave({...legacy, crmLogs: []}, current, 'admin');
  assert.deepEqual(saved, {...current, crmLogs: []});
  assert.equal(current.crmLogs?.length, 1);
});

test('member cannot change company settings or templates while omitting shared collections', () => {
  for (const change of [{company: {...legacy.company, name: '新公司'}}, {templates: []}]) {
    assert.throws(() => prepareWorkspaceSave({...legacy, ...change}, current, 'member'),
      error => error instanceof ApiError && error.status === 403);
  }
});
