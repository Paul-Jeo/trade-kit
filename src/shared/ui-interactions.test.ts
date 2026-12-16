import assert from 'node:assert/strict';
import test from 'node:test';
import {computeHelpTipPosition, hasScrollTarget, isHelpTipAnchorVisible, isImeComposing, notification, shouldBlockUnsavedNavigation, shouldTriggerUndoShortcut} from './ui-interactions.ts';

test('notifications preserve legacy success and distinguish errors and informational messages', () => {
  assert.deepEqual(notification('已保存'), {text: '已保存', kind: 'success', action: undefined, duration: 4200});
  assert.equal(notification({text: '保存失败', kind: 'error'}).kind, 'error');
  assert.equal(notification({text: '请填写目的港', kind: 'info'}).kind, 'info');
});

test('only a complete undo action extends the notification to 5200 ms', () => {
  let restored = false;
  const onAction = () => { restored = true; };
  const toast = notification({text: '已移除产品', actionLabel: '撤销', onAction});
  assert.equal(toast.duration, 5200);
  assert.equal(toast.action?.label, '撤销');
  assert.equal(restored, false);
  toast.action?.run();
  assert.equal(restored, true);
  assert.equal(notification({text: '已移除产品', actionLabel: '撤销'}).duration, 4200);
  assert.equal(notification({text: '已移除产品', onAction}).action, undefined);
});

test('IME detection accepts native composition and the legacy 229 key code', () => {
  assert.ok(isImeComposing({nativeEvent: {isComposing: true}, keyCode: 13}));
  assert.ok(isImeComposing({nativeEvent: {isComposing: false}, keyCode: 229}));
  assert.ok(isImeComposing({keyCode: 229}));
  assert.equal(isImeComposing({nativeEvent: {isComposing: false}, keyCode: 13}), false);
});

test('scroll reset yields to hash, focus field, and order issue navigation', () => {
  assert.ok(hasScrollTarget({hash: '#buyer'}));
  assert.ok(hasScrollTarget({hash: '', state: {focusField: 'name'}}));
  assert.ok(hasScrollTarget({hash: '', state: {orderIssue: {field: 'price'}}}));
  assert.equal(hasScrollTarget({hash: '', state: null}), false);
});

test('undo shortcut triggers outside editable controls and never hijacks text input undo', () => {
  const button = {tagName: 'BUTTON'} as unknown as EventTarget;
  const input = {tagName: 'INPUT'} as unknown as EventTarget;
  const textarea = {tagName: 'TEXTAREA'} as unknown as EventTarget;
  const editable = {tagName: 'DIV', isContentEditable: true} as unknown as EventTarget;
  assert.equal(shouldTriggerUndoShortcut({key: 'z', metaKey: true, target: button}), true);
  assert.equal(shouldTriggerUndoShortcut({key: 'Z', ctrlKey: true, target: button}), true);
  assert.equal(shouldTriggerUndoShortcut({key: 'z', metaKey: true, shiftKey: true, target: button}), false);
  assert.equal(shouldTriggerUndoShortcut({key: 'z', metaKey: true, isComposing: true, target: button}), false);
  assert.equal(shouldTriggerUndoShortcut({key: 'z', metaKey: true, target: input}), false);
  assert.equal(shouldTriggerUndoShortcut({key: 'z', metaKey: true, target: textarea}), false);
  assert.equal(shouldTriggerUndoShortcut({key: 'z', metaKey: true, target: editable}), false);
});

test('unsaved blocker permits switching hidden settings tabs while still guarding route exits', () => {
  assert.equal(shouldBlockUnsavedNavigation(false, '/settings', '/records'), false);
  assert.equal(shouldBlockUnsavedNavigation(true, '/settings', '/settings'), false);
  assert.equal(shouldBlockUnsavedNavigation(true, '/settings/', '/settings'), false);
  assert.equal(shouldBlockUnsavedNavigation(true, '/Settings', '/settings'), false);
  assert.equal(shouldBlockUnsavedNavigation(true, '/settings', '/Settings/'), false);
  assert.equal(shouldBlockUnsavedNavigation(true, '/Settings', '/records'), true);
  assert.equal(shouldBlockUnsavedNavigation(true, '/settings', '/records'), true);
  assert.equal(shouldBlockUnsavedNavigation(true, '/orders/ord-1/preview', '/orders/ord-1/preview'), true);
  assert.equal(shouldBlockUnsavedNavigation(true, '/library', '/glossary'), true);
});

test('HelpTip positioning aligns below near anchor, flips above near bottom, and clamps viewport bounds', () => {
  const below = computeHelpTipPosition(
    {top: 100, bottom: 120, left: 400, width: 20},
    {width: 220, height: 60},
    {width: 1200, height: 800},
  );
  assert.deepEqual(below, {top: 128, left: 388, side: 'bottom'});

  const flipped = computeHelpTipPosition(
    {top: 740, bottom: 760, left: 400, width: 20},
    {width: 220, height: 60},
    {width: 1200, height: 800},
  );
  assert.deepEqual(flipped, {top: 672, left: 388, side: 'top'});

  const leftClamped = computeHelpTipPosition(
    {top: 100, bottom: 120, left: 8, width: 20},
    {width: 220, height: 60},
    {width: 1200, height: 800},
  );
  assert.equal(leftClamped.left, 12);

  const rightClamped = computeHelpTipPosition(
    {top: 100, bottom: 120, left: 1170, width: 20},
    {width: 220, height: 60},
    {width: 1200, height: 800},
  );
  assert.equal(rightClamped.left, 968);

  const topClamped = computeHelpTipPosition(
    {top: -40, bottom: -20, left: 4, width: 20},
    {width: 240, height: 60},
    {width: 320, height: 600},
  );
  assert.equal(topClamped.top, 12);
  assert.equal(topClamped.left, 12);
});

test('isHelpTipAnchorVisible detects off-screen or zero-size anchors so scrolled tooltips close', () => {
  const viewport = {width: 390, height: 800};
  assert.equal(isHelpTipAnchorVisible({top: 100, bottom: 120, left: 80, right: 100, width: 20, height: 20}, viewport), true);
  assert.equal(isHelpTipAnchorVisible({top: -497.5, bottom: -477.5, left: 80, right: 100, width: 20, height: 20}, viewport), false);
  assert.equal(isHelpTipAnchorVisible({top: 800, bottom: 820, left: 80, right: 100, width: 20, height: 20}, viewport), false);
  assert.equal(isHelpTipAnchorVisible({top: 100, bottom: 120, left: -20, right: 0, width: 20, height: 20}, viewport), false);
  assert.equal(isHelpTipAnchorVisible({top: 100, bottom: 100, left: 80, right: 80, width: 0, height: 0}, viewport), false);
});
