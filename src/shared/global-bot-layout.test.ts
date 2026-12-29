import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  GLOBAL_BOT_DEFAULT_WIDTH,
  GLOBAL_BOT_LAYOUT_STORAGE_KEY,
  GLOBAL_BOT_MAX_WIDTH,
  GLOBAL_BOT_MIN_WIDTH,
  clampGlobalBotWidth,
  computeResizedGlobalBotWidth,
  loadGlobalBotLayout,
  normalizeGlobalBotDock,
  saveGlobalBotLayout,
} from './global-bot-layout.ts';

test('clampGlobalBotWidth enforces 260-520px bounds and defaults to 312px', () => {
  assert.equal(clampGlobalBotWidth(100), GLOBAL_BOT_MIN_WIDTH);
  assert.equal(clampGlobalBotWidth(800), GLOBAL_BOT_MAX_WIDTH);
  assert.equal(clampGlobalBotWidth(365.4), 365);
  assert.equal(clampGlobalBotWidth(Number.NaN), GLOBAL_BOT_DEFAULT_WIDTH);
  assert.equal(clampGlobalBotWidth('invalid'), GLOBAL_BOT_DEFAULT_WIDTH);
  assert.equal(GLOBAL_BOT_DEFAULT_WIDTH, 312);
});

test('computeResizedGlobalBotWidth handles both right-dock and left-dock drag directions', () => {
  assert.equal(
    computeResizedGlobalBotWidth({dock: 'right', startWidth: 312, startX: 1000, currentX: 920}),
    392,
  );
  assert.equal(
    computeResizedGlobalBotWidth({dock: 'right', startWidth: 312, startX: 1000, currentX: 1200}),
    GLOBAL_BOT_MIN_WIDTH,
  );
  assert.equal(
    computeResizedGlobalBotWidth({dock: 'left', startWidth: 312, startX: 500, currentX: 600}),
    412,
  );
  assert.equal(
    computeResizedGlobalBotWidth({dock: 'left', startWidth: 312, startX: 500, currentX: 900}),
    GLOBAL_BOT_MAX_WIDTH,
  );
});

test('loadGlobalBotLayout / saveGlobalBotLayout persist width and dock position safely', () => {
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
  };
  assert.deepEqual(loadGlobalBotLayout(storage), {width: 312, dock: 'right'});

  saveGlobalBotLayout({width: 440, dock: 'left'}, storage);
  assert.deepEqual(loadGlobalBotLayout(storage), {width: 440, dock: 'left'});

  store.set(GLOBAL_BOT_LAYOUT_STORAGE_KEY, '{bad-json');
  assert.deepEqual(loadGlobalBotLayout(storage), {width: 312, dock: 'right'});
  assert.equal(normalizeGlobalBotDock('unknown'), 'right');
  assert.equal(normalizeGlobalBotDock('left'), 'left');
});
