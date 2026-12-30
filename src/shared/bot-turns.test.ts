import test from 'node:test';
import assert from 'node:assert/strict';
import {createBotTurns} from './bot-turns.ts';

test('a remounted workbench sees sidebar progress and ignores stale events and completion', () => {
  const turns = createBotTurns();
  const first = turns.begin('a', 'scope', '正在调用');
  let renders = 0;
  const stop = turns.subscribe(() => renders++);
  const event = {kind: 'status' as const, generation: 2, runId: 'run', chatId: 'a', updatedAt: ''};
  turns.receive({...event, text: '正在思考…'});
  stop();
  turns.receive({...event, text: '第一段'});
  turns.receive({...event, toolCall: {name:'lookup',label:'查询',status:'running'}});
  turns.receive({...event, runId: 'old', text: '过期'});
  turns.receive({...event, generation: 1, text: '过期'});
  const cur = turns.snapshot().a;
  assert.equal(cur.status, '正在查询…');
  assert.equal(cur.streamText, '第一段');
  assert.equal(cur.toolCalls.length, 1);
  assert.equal(renders, 1);
  turns.reset();
  const next = turns.begin('a', 'scope', '新会话');
  turns.finish(first);
  assert.equal(turns.snapshot().a.status, '新会话');
  turns.finish(next);
  assert.deepEqual(turns.snapshot(), {});
});
