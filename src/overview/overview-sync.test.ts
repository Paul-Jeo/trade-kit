import test from 'node:test';
import assert from 'node:assert/strict';
import {idleBotSchedulerStatus} from '../bot-desktop-bridge.ts';
import {startOverviewSync} from './overview-sync.ts';

test('overview starts one CRM run only on an available, idle desktop', async () => {
  const calls: unknown[] = [];
  const scheduler = idleBotSchedulerStatus();
  const desktop = {
    getSchedulerStatus: async () => scheduler,
    triggerOwnRun: async (input: unknown) => {
      calls.push(input);
      return {ok: true};
    },
  };
  assert.equal(await startOverviewSync(null), '已刷新最新数据');
  assert.equal(await startOverviewSync(desktop), '已刷新最新数据');
  Object.assign(scheduler, {available: true, paused: true});
  assert.match(await startOverviewSync(desktop), /已暂停/);
  scheduler.paused = false;
  scheduler.state = 'running';
  assert.match(await startOverviewSync(desktop), /正在整理/);
  assert.equal(calls.length, 0);
  scheduler.state = 'idle';
  assert.match(await startOverviewSync(desktop), /已触发/);
  assert.equal(calls.length, 1);
  assert.partialDeepStrictEqual(calls[0], {kind: 'crm_daily', autoSyncUnbound: true});
  assert.match(await startOverviewSync({...desktop, triggerOwnRun: async () => ({ok: false})}), /已刷新现有数据/);
});
