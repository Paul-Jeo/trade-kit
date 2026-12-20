import assert from 'node:assert/strict';
import {test} from 'node:test';
import {idleBotDesktopStatus, idleBotSchedulerStatus, normalizeBotEffort, normalizeBotSmokeInput, validateBotSmokeOutput} from './bot-desktop-bridge.ts';

test('bot effort and smoke input expose only the locked options', () => {
  assert.equal(idleBotDesktopStatus(9).generation, 9);
  for (const effort of ['low', 'medium', 'high']) {
    assert.equal(normalizeBotEffort(effort), effort);
    assert.deepEqual(normalizeBotSmokeInput({effort}), {effort});
  }
  for (const effort of ['xhigh', 'HIGH', 'low ', '', 1, [], null, {}]) {
    assert.equal(normalizeBotEffort(effort), null);
    assert.equal(normalizeBotSmokeInput({effort}), null);
  }
  for (const input of [undefined, null, {}, {effort: undefined}]) assert.deepEqual(normalizeBotSmokeInput(input), {});
  for (const input of [1, true, [], 'high', {prompt: 'x'}, {effort: 'low', path: 'x'}]) {
    assert.equal(normalizeBotSmokeInput(input), null);
  }
});

test('only closed, bounded smoke results are accepted', () => {
  const valid = {ok: true, summary: '正常', proposedStage: null, riskCount: 0};
  for (const proposedStage of [null, 'S1', 'S2', 'S3', 'S4', 'S5']) {
    const output = {...valid, proposedStage, riskCount: 50, summary: '字'.repeat(500)};
    assert.deepEqual(validateBotSmokeOutput(output), output);
  }
  assert.deepEqual(validateBotSmokeOutput({...valid, summary: ' 正常 '}), valid);
  for (const raw of [null, [], {}, 'x', {...valid, extra: true}, {...valid, ok: false},
    ...['', ' ', 'a\0b', '字'.repeat(501), 1].map(summary => ({...valid, summary})),
    ...['s1', 'S6', 1, undefined].map(proposedStage => ({...valid, proposedStage})),
    ...[-1, 51, 1.5, NaN, Infinity, '0'].map(riskCount => ({...valid, riskCount}))]) {
    assert.equal(validateBotSmokeOutput(raw), null);
  }
});

test('scheduler defaults expose no device, work or error across sessions', () => {
  assert.deepEqual(idleBotSchedulerStatus(), {available: false, serverBound: false, deviceId: null, paused: false,
    state: 'idle', activeRunId: null, activeJobId: null, lastSyncAt: null, lastError: ''});
});
