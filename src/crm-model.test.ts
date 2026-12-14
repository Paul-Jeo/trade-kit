import test from 'node:test';
import assert from 'node:assert/strict';
import {seed} from './domain.ts';
import {validateData} from '../server/validation.ts';
import {computeCrmDashboard, filterCrmCustomers} from './crm/model.ts';
import {createCrmLog} from './crm/logs.ts';
import {feishuRecordToCustomer} from './crm/records.ts';
import {patchCustomerCrm, restoreArchivedCustomer} from './crm/writeback.ts';

test('CRM model preserves Feishu fields, supports D-tier archive/restore and passes server validation', () => {
  const c1 = feishuRecordToCustomer({
    record_id: 'rec1',
    customer: '張承民',
    tier_code: 'A',
    stage: '③ 已报价/方案',
    todo_status: '🔴 客户刚回·今日必回',
    last_speaker: '🔴 客户最后发',
    owner: '彭鑫宇',
    silent_days: 1,
    city_port: 'Pasay City',
    volume: '100–450kW 中单',
    brands: '晶澳 JA, 隆基 LONGi',
    needs: '650W 100-500kW',
    next_action: '确认报价与交期',
    meta_url: 'https://business.facebook.com/latest/inbox/all',
  })!;
  const c2 = feishuRecordToCustomer({
    record_id: 'rec2',
    customer: 'Alvin Cruz',
    tier_code: 'B',
    stage: '⑦ 沉默待激活',
    todo_status: '🟠 超期未跟',
    owner: 'Paul Zhou',
    silent_days: 9,
    brands: '古瑞瓦特 Growatt',
  })!;

  const archived = patchCustomerCrm(c1, {tier: 'D'});
  assert.equal(archived.crm?.tier, 'D');
  assert.equal(archived.crm?.archivedPrevTier, 'A');

  const restored = restoreArchivedCustomer(archived);
  assert.equal(restored.crm?.tier, 'A');
  assert.equal(restored.crm?.archivedPrevTier, undefined);

  const dash = computeCrmDashboard([restored, c2, patchCustomerCrm(c2, {tier: 'D'})]);
  assert.equal(dash.totalActive, 2);
  assert.equal(dash.archived, 1);
  assert.equal(dash.mustReply, 1);
  assert.equal(dash.dueFollowup, 1);
  assert.equal(dash.tierA, 1);
  assert.equal(dash.silentActivate, 1);
  assert.equal(dash.byBrand.find(b => b.label === '晶澳 JA')?.count, 1);
  assert.equal(dash.byOwner.find(o => o.label === '彭鑫宇')?.mustReply, 1);

  const mustList = filterCrmCustomers([restored, c2], {
    archived: false, quickFilter: 'must_reply', owner: '', tier: '', query: '',
  });
  assert.equal(mustList.length, 1);
  assert.equal(mustList[0].name, '張承民');

  const data = seed();
  data.customers = [restored, c2];
  data.crmLogs = [createCrmLog({
    customerId: restored.id,
    customerName: restored.name,
    channel: 'Meta Messenger',
    actionType: '发送报价',
    summary: '发出 JA 715W FOB 报价',
    detail: '280块 $0.082/W',
    owner: '彭鑫宇',
  })];
  assert.doesNotThrow(() => validateData(data));
});
