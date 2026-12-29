import assert from 'node:assert/strict';
import {test} from 'node:test';
import {accountNameError, isValidPhone, normalizePhone, passwordError} from './account-rules.ts';

test('accept mainland mobiles and international numbers after removing spaces and hyphens', () => {
  assert.equal(normalizePhone(' +84 901-234 567 '), '+84901234567');
  for (const phone of ['138-0013-8000', '199 0000 0000', '+1234567', '+123456789012345']) {
    assert.equal(isValidPhone(phone), true, phone);
  }
  for (const phone of ['', '12800138000', '1380013800', '138001380000', '1380013800x', '+01234567',
    '+123456', '+1234567890123456', '+84 (901) 1234567']) {
    assert.equal(isValidPhone(phone), false, phone);
  }
});

test('credentials retain password spacing, 8–200 characters and 1–80 character names', () => {
  assert.ok(passwordError('1234567'));
  assert.equal(passwordError(' 123456 '), '');
  assert.equal(passwordError('a'.repeat(200)), '');
  assert.ok(passwordError('a'.repeat(201)));
  assert.ok(accountNameError('  '));
  assert.ok(accountNameError('a\0b'));
  assert.equal(accountNameError('林'.repeat(80)), '');
  assert.ok(accountNameError('林'.repeat(81)));
  assert.match(accountNameError('', true), /手机号/);
});
