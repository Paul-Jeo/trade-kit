import assert from 'node:assert/strict';
import test from 'node:test';
import {ApiError} from '../api-error.ts';
import {
  isStaleVersion,
  parseItineraryPatch,
  parseMinutePatch,
} from './validation.ts';

test('a patch carries the updatedAt its editor loaded, and refuses to carry nothing else', () => {
  const loadedAt = '2026-12-30T08:00:00.000Z';

  const itinerary = parseItineraryPatch({ title: '胡志明客户上门拜访', expectedUpdatedAt: loadedAt });
  assert.equal(itinerary.title, '胡志明客户上门拜访');
  // The server compares in its own normalised form, so an equivalent offset spelling is accepted.
  assert.equal(parseItineraryPatch({ status: 'confirmed', expectedUpdatedAt: '2026-12-30T16:00:00+08:00' }).expectedUpdatedAt, loadedAt);
  assert.equal(itinerary.expectedUpdatedAt, loadedAt);
  assert.equal(parseItineraryPatch({ location: '工厂门口' }).expectedUpdatedAt, undefined, 'older clients may omit it');

  const minute = parseMinutePatch({ summary: '客户确认 2 柜', expectedUpdatedAt: loadedAt });
  assert.equal(minute.summary, '客户确认 2 柜');
  assert.equal(minute.expectedUpdatedAt, loadedAt);
  assert.equal(parseMinutePatch({ summary: '客户确认 2 柜' }).expectedUpdatedAt, undefined);

  assert.throws(() => parseItineraryPatch({ title: '只有版本', expectedUpdatedAt: 'yesterday' }), ApiError);
  assert.throws(() => parseItineraryPatch({ expectedUpdatedAt: loadedAt }), /没有需要更新的内容/);
  assert.throws(() => parseMinutePatch({ expectedUpdatedAt: loadedAt }), /没有需要更新的内容/);
  assert.throws(() => parseItineraryPatch({ version: 3, title: 'x' }), /不支持的字段/);
});

test('a save is stale only when the editor named a version and the stored one differs', () => {
  assert.equal(isStaleVersion(undefined, '2026-12-30T08:00:00.000Z'), false);
  assert.equal(isStaleVersion('2026-12-30T08:00:00.000Z', '2026-12-30T08:00:00.000Z'), false);
  assert.equal(isStaleVersion('2026-12-30T08:00:00.000Z', '2026-12-30T08:00:01.000Z'), true);
  assert.equal(isStaleVersion('', '2026-12-30T08:00:00.000Z'), true);
});
