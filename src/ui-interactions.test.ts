import assert from 'node:assert/strict';
import test from 'node:test';
import {hasScrollTarget, isImeComposing, notification, shouldTriggerUndoShortcut} from './ui-interactions.ts';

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
