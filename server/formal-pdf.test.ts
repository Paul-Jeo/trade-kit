import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { templatePython as python } from './templates/engine.ts';
import { createOrder, orderLayout } from '../src/documents.ts';
import { validateTemplateConfig } from './template-validation.ts';
import { readFileSync } from 'node:fs';

test('formal amount words, pagination, fonts and content', () => {
  execFileSync(python, ['-X', 'utf8', 'tests/pdf/formal-check.py'], { windowsHide:true, env:{...process.env, PYTHONUTF8:'1'}, stdio: 'pipe', timeout: 120000 });
});
test('formal templates are accepted and new orders default to formal', () => {
  const fixture = JSON.parse(readFileSync('design/formal/proforma.json', 'utf8'));
  validateTemplateConfig({ ...fixture.template, layout: 'formal' });
  const data = { company: fixture.company, quotes: [], documentSettings: undefined } as any;
  const order = createOrder(fixture.template, data);
  assert.equal(order.template.layout, 'formal');
  assert.equal(orderLayout(order), 'formal');
  assert.equal(fixture.template.layout, undefined);
  assert.equal(orderLayout(createOrder({ ...fixture.template, layout: 'dongming' }, data)), 'formal');
});
