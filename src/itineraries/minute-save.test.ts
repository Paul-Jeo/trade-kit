import assert from 'node:assert/strict';
import test from 'node:test';
import type {MeetingActionItem} from '../itinerary-types.ts';
import {minuteSavedNotice, sameActionItems} from '../itinerary-types.ts';

const loaded: MeetingActionItem[] = [
  { id: 'act-1', text: '发送正式 PI 报价', owner: 'Alice', dueDate: '2026-07-03', done: false },
  { id: 'act-2', text: '确认船期', owner: 'Bob', dueDate: null, done: false },
];

test('an editor that did not touch the action items recognises them as unchanged', () => {
  assert.equal(sameActionItems(loaded, loaded), true);
  // The same items copied into new objects (as React state updates do) still count as unchanged.
  assert.equal(sameActionItems(loaded.map(item => ({ ...item })), loaded), true);
  // Adding, removing, rewording or ticking one makes them changed, so a save has to send them.
  assert.equal(sameActionItems([...loaded, { id: 'act-3', text: '寄样', owner: '', dueDate: null, done: false }], loaded), false);
  assert.equal(sameActionItems(loaded.slice(0, 1), loaded), false);
  assert.equal(sameActionItems([{ ...loaded[0]!, done: true }, loaded[1]!], loaded), false);
  assert.equal(sameActionItems([{ ...loaded[0]!, text: '发送修订后的 PI' }, loaded[1]!], loaded), false);
});

test('the notice after saving a minute says exactly what happened to the CRM follow-up', () => {
  assert.deepEqual(minuteSavedNotice({ syncedEventId: 'minute-followup:1' }), {
    text: '会议纪要已保存并同步回客户跟进',
    kind: 'success',
  });
  assert.deepEqual(minuteSavedNotice({}), { text: '会议纪要已保存', kind: 'success' });
  // The minute exists, but the follow-up the editor asked for was not written; say so.
  assert.deepEqual(minuteSavedNotice({ syncSkipped: 'crm_disabled' }), {
    text: '会议纪要已保存；CRM 已停用，没有同步跟进记录',
    kind: 'info',
  });
});
