import assert from 'node:assert/strict';
import {test} from 'node:test';
import {intervalsOverlap, type ItineraryItem, type MeetingMinute} from '../itinerary-types.ts';
import {
  buildWeekColumns,
  detectLocalOverlapIds,
  formatMinuteMarkdown,
  formatMonogram,
  formatWeekRangeLabel,
  groupItinerariesByDay,
  parseAttendeesInput,
  startOfWeekMonday,
} from './schedule.ts';

function makeItinerary(overrides: Partial<ItineraryItem>): ItineraryItem {
  return {
    id: 'it-1',
    workspaceId: 'local',
    customerId: 'cust-1',
    customerName: 'Alpha Solar',
    title: '现场拜访',
    visitType: 'visit',
    status: 'confirmed',
    startAt: '2026-06-15T02:00:00.000Z',
    endAt: '2026-06-15T03:00:00.000Z',
    location: '胡志明市',
    owner: '张明',
    attendees: ['张明', '阮经理'],
    objective: '确认 550W 规格',
    travelNotes: '',
    createdBy: 'u1',
    createdByName: '张明',
    createdAt: '2026-06-10T00:00:00.000Z',
    updatedAt: '2026-06-10T00:00:00.000Z',
    ...overrides,
  };
}

test('intervalsOverlap detects overlap and excludes adjacent touching slots', () => {
  assert.equal(
    intervalsOverlap('2026-06-15T02:00:00Z', '2026-06-15T03:00:00Z', '2026-06-15T02:30:00Z', '2026-06-15T03:30:00Z'),
    true,
  );
  assert.equal(
    intervalsOverlap('2026-06-15T02:00:00Z', '2026-06-15T03:00:00Z', '2026-06-15T03:00:00Z', '2026-06-15T04:00:00Z'),
    false,
  );
  assert.equal(
    intervalsOverlap('2026-06-15T02:00:00Z', '2026-06-15T03:00:00Z', '2026-06-15T04:00:00Z', '2026-06-15T05:00:00Z'),
    false,
  );
});

test('detectLocalOverlapIds flags only non-cancelled overlapping slots for the same owner', () => {
  const a = makeItinerary({id: 'a', owner: 'Alice', startAt: '2026-06-15T09:00:00Z', endAt: '2026-06-15T11:00:00Z'});
  const b = makeItinerary({id: 'b', owner: 'alice', startAt: '2026-06-15T10:00:00Z', endAt: '2026-06-15T12:00:00Z'});
  const c = makeItinerary({id: 'c', owner: 'Bob', startAt: '2026-06-15T10:00:00Z', endAt: '2026-06-15T12:00:00Z'});
  const d = makeItinerary({id: 'd', owner: 'Alice', status: 'cancelled', startAt: '2026-06-15T09:30:00Z', endAt: '2026-06-15T10:30:00Z'});
  const e = makeItinerary({id: 'e', owner: 'Alice', startAt: '2026-06-15T12:00:00Z', endAt: '2026-06-15T13:00:00Z'});

  const ids = detectLocalOverlapIds([a, b, c, d, e]);
  assert.deepEqual([...ids].sort(), ['a', 'b']);
});

test('week schedule helpers align to Monday and group items chronologically', () => {
  // 2026-06-17 is Wednesday -> Monday is 2026-06-15
  const monday = startOfWeekMonday(new Date(2026, 5, 17, 14, 0));
  const cols = buildWeekColumns(monday, new Date(2026, 5, 17));
  assert.equal(cols.length, 7);
  assert.equal(cols[0].dateKey, '2026-06-15');
  assert.equal(cols[0].weekdayLabel, '周一');
  assert.equal(cols[2].isToday, true);
  assert.equal(cols[6].dateKey, '2026-06-21');
  assert.equal(formatWeekRangeLabel(monday), '2026年6月15日 – 6月21日');

  const late = makeItinerary({id: 'late', startAt: new Date(2026, 5, 15, 16, 0).toISOString(), endAt: new Date(2026, 5, 15, 17, 0).toISOString()});
  const early = makeItinerary({id: 'early', startAt: new Date(2026, 5, 15, 9, 0).toISOString(), endAt: new Date(2026, 5, 15, 10, 0).toISOString()});
  const grouped = groupItinerariesByDay([late, early], cols);
  assert.deepEqual(grouped.get('2026-06-15')?.map(x => x.id), ['early', 'late']);
});

test('parseAttendeesInput splits mixed punctuation and deduplicates', () => {
  assert.deepEqual(
    parseAttendeesInput('张明、李华, 阮总，张明; 王工\n'),
    ['张明', '李华', '阮总', '王工'],
  );
});

test('formatMinuteMarkdown renders structured Markdown for sharing', () => {
  const minute: MeetingMinute = {
    id: 'm1',
    workspaceId: 'local',
    customerId: 'cust-1',
    customerName: 'Alpha Solar Co.',
    itineraryId: 'it-1',
    itineraryTitle: '胡志明拜访',
    title: 'Q3 首批 550W 组件洽谈',
    metAt: '2026-06-15T06:00:00.000Z',
    location: '胡志明市第一郡',
    attendees: ['张明', 'Mr. Nguyen'],
    summary: '确认 2 个高柜试单意向。',
    customerNeeds: '550W 双玻组件，需 TUV 证书。',
    commercialSignals: '目标价 $0.108/W，30% 定金。',
    actionItems: [
      {id: 'a1', text: '发送正式 PI', owner: '张明', dueDate: '2026-06-18', done: false},
      {id: 'a2', text: '寄送认证资料', owner: '李华', dueDate: null, done: true},
    ],
    nextFollowUpAt: '2026-06-18',
    syncedCrmEventId: null,
    createdBy: 'u1',
    createdByName: '张明',
    createdAt: '2026-06-15T07:00:00.000Z',
    updatedAt: '2026-06-15T07:00:00.000Z',
  };
  const md = formatMinuteMarkdown(minute);
  assert.match(md, /# Q3 首批 550W 组件洽谈/);
  assert.match(md, /\*\*客户\*\*：Alpha Solar Co\./);
  assert.match(md, /\*\*地点\*\*：胡志明市第一郡/);
  assert.match(md, /## 会谈摘要\n确认 2 个高柜试单意向。/);
  assert.match(md, /## 客户需求与规格\n550W 双玻组件，需 TUV 证书。/);
  assert.match(md, /## 商务信号\n目标价 \$0\.108\/W，30% 定金。/);
  assert.match(md, /- \[ \] 发送正式 PI（张明 · 2026-06-18）/);
  assert.match(md, /- \[x\] 寄送认证资料（李华）/);
});

test('formatMonogram extracts two-letter ASCII initials or CJK prefix cleanly', () => {
  assert.equal(formatMonogram('Mekong Sun Energy'), 'MS');
  assert.equal(formatMonogram('胡志明太阳能源'), '胡志');
  assert.equal(formatMonogram('Alpha'), 'AL');
  assert.equal(formatMonogram('   '), '—');
});
