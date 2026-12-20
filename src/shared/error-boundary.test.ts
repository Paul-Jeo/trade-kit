import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {
  ERROR_BOUNDARY_COPY,
  errorBoundaryStateFromError,
  initialErrorBoundaryState,
  shouldResetErrorBoundary,
} from './error-boundary-state.ts';

test('ErrorBoundary state helpers capture errors, reset on route change, and keep plain Chinese copy', () => {
  assert.deepEqual(initialErrorBoundaryState(), {hasError: false});
  assert.deepEqual(errorBoundaryStateFromError(), {hasError: true});

  assert.equal(shouldResetErrorBoundary({hasError: false}, '/a', '/b'), false);
  assert.equal(shouldResetErrorBoundary({hasError: true}, '/a', '/a'), false);
  assert.equal(shouldResetErrorBoundary({hasError: true}, '/orders/1', '/records'), true);

  assert.equal(ERROR_BOUNDARY_COPY.title, '页面遇到一点小问题');
  assert.ok(ERROR_BOUNDARY_COPY.description.includes('已填写的草稿仍保留在本机'));
  assert.equal(ERROR_BOUNDARY_COPY.retryLabel, '重试当前页面');
  assert.equal(ERROR_BOUNDARY_COPY.homeLabel, '返回首页');
});

test('ErrorBoundary.tsx never renders raw error stacks and App.tsx mounts app + route boundaries', () => {
  const boundarySource = readFileSync(join(process.cwd(), 'src/shared/ErrorBoundary.tsx'), 'utf8');
  assert.ok(boundarySource.includes('getDerivedStateFromError'));
  assert.ok(boundarySource.includes('componentDidCatch'));
  assert.ok(boundarySource.includes('shouldResetErrorBoundary'));
  assert.equal(boundarySource.includes('error.stack'), false);
  assert.equal(boundarySource.includes('error.message'), false);
  const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
  assert.equal(emojiRegex.test(boundarySource), false);

  const appSource = readFileSync(join(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.match(appSource, /<ErrorBoundary\s+scope="app"\s+resetKey=\{location\.pathname\}/);
  assert.match(appSource, /<ErrorBoundary\s+scope="route"\s+resetKey=\{location\.pathname\}\s+onGoHome=\{\(\)\s*=>\s*navigate\('\/'\)\}/);
});
