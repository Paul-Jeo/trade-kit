import assert from 'node:assert/strict';
import {existsSync, globSync, readFileSync} from 'node:fs';
import {dirname, join, normalize} from 'node:path';
import {test} from 'node:test';
import {
  auditFrontendSources,
  auditImportBoundaries,
  localImports,
} from '../scripts/check-boundaries.mjs';
import {renderSources} from '../server/render-service.ts';

const read = file => readFileSync(file, 'utf8');

test('documentation links resolve across root, docs, specs, and tests', () => {
  const missing = [];
  for (const file of globSync(['*.md', '{docs,specs,tests}/**/*.md'])) {
    for (const [, href] of read(file).matchAll(/\]\(([^\s)]+)\)/g)) {
      const path = decodeURIComponent(href.split(/[?#]/)[0]);
      if (!path || /^(?:\w+:|\/\/)/.test(path)) continue;
      if (!existsSync(join(dirname(file), path))) missing.push(`${file} → ${href}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('Node imports have extensions and browser modules stay inside the build inputs', async () => {
  assert.deepEqual(await auditImportBoundaries(), []);
  // Falsifiable negative probe: src/ (including tests) must never import tests/.
  const probe = await auditImportBoundaries(
    ['src/shared/ui.tsx'],
    new Map([['src/shared/ui.tsx', `${read('src/shared/ui.tsx')}\nimport '../../tests/freeze/helpers.ts';\n`]]),
  );
  assert.ok(probe.some(v => v.includes('Forbidden import of tests/')), 'expected src/ -> tests/ violation');
});

test('PDF cache fingerprint covers rendering dependencies', async () => {
  const covered = new Set(renderSources.map(normalize));
  // Database access and HTTP errors do not shape the document.
  const boundary = new Set(['server/store.ts', 'server/api-error.ts'].map(normalize));
  const modules = new Set(['server/render-service.ts', 'server/storage/quote-content.ts'].map(normalize));
  for (const file of modules) {
    assert.ok(covered.has(file), `Missing PDF fingerprint input: ${file}`);
    for (const dep of await localImports(file, true)) if (!boundary.has(dep)) modules.add(dep);
  }
});

test('frontend layers stay unidirectional and runtime-acyclic (app -> features -> shared -> core)', async () => {
  const allFiles = globSync('src/**/*.{ts,tsx}').map(f => f.replaceAll('\\', '/')).sort();
  const baseline = await auditFrontendSources(allFiles);
  assert.deepEqual(baseline.violations, []);
  assert.deepEqual(baseline.cycles, []);

  // Source-parsed regression probes covering extension mapping, root paths, and verbatimModuleSyntax runtime edges.
  const inject = (file, line) => auditFrontendSources(allFiles, new Map([[file, `${read(file)}\n${line}\n`]]));
  for (const [file, line] of [
    ['src/shared/ui.tsx', "import '../App';"],
    ['src/shared/ui.tsx', "import '../App.js';"],
    ['src/shared/ui.tsx', "import '/src/App.tsx';"],
    ['src/backup-codec.ts', "import './shared/ui-errors.ts';"],
  ]) {
    const res = await inject(file, line);
    assert.ok(res.violations.some(v => !v.includes('unresolved')), `expected layer violation: ${file} + ${line}`);
  }
  for (const [file, line] of [
    ['src/orders/stage.ts', "import '../crm/customer-views.js';"],
    ['src/orders/stage.ts', "export {} from '../crm/customer-views.ts';"],
    ['src/orders/stage.ts', "import {type CustomerViewMode} from '../crm/customer-views.ts'; export type Probe = CustomerViewMode;"],
  ]) {
    assert.ok((await inject(file, line)).cycles.length > 0, `expected runtime cycle: ${file} + ${line}`);
  }
  const erasedTypeOnly = await inject(
    'src/orders/stage.ts',
    "import type {CustomerViewMode} from '../crm/customer-views.ts'; export type Probe = CustomerViewMode;",
  );
  assert.deepEqual(erasedTypeOnly.cycles, []);
});
