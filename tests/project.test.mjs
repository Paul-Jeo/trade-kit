import assert from 'node:assert/strict';
import {existsSync, globSync, readFileSync} from 'node:fs';
import {dirname, extname, join, normalize} from 'node:path';
import {test} from 'node:test';
import {parseSync, transformWithOxc} from 'vite';
import {renderSources} from '../server/render-service.ts';

const read = file => readFileSync(file, 'utf8');
const assetExtensions = new Set(['.css', '.json', '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.pdf']);

test('documentation links resolve, including historical acceptance records', () => {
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

function extractLocalSpecifiers(file, source) {
  const {program, module, errors} = parseSync(file, source);
  assert.deepEqual(errors, [], file);
  const specifiers = [
    ...program.body
      .filter(n => (n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration') && n.source?.value)
      .map(n => n.source.value),
    ...module.dynamicImports.map(({moduleRequest: {start, end}}) => source.slice(start + 1, end - 1)),
  ];
  return specifiers
    .map(spec => spec.split(/[?#]/)[0])
    .filter(spec => spec.startsWith('.') || /^\/(?:src|server|tests)\//.test(spec))
    .map(spec => (spec.startsWith('/') ? normalize(spec.slice(1)) : join(dirname(file), spec)));
}

async function localImports(file, runtimeOnly = false, sourceOverride) {
  const source = sourceOverride ?? read(file);
  if (!runtimeOnly) return extractLocalSpecifiers(file, source);
  const {code} = await transformWithOxc(source, file, {typescript: {onlyRemoveTypeImports: true}});
  return extractLocalSpecifiers(file.replace(/\.tsx?$/, '.js'), code);
}

test('Node imports have extensions and browser modules stay inside the build inputs', async () => {
  for (const file of globSync('{src,server}/**/*.{ts,tsx}')) {
    for (const path of await localImports(file)) {
      const edge = `${file} → ${path}`;
      if (file.endsWith('.ts')) assert.ok(extname(path), edge);
      const client = file.startsWith('src');
      if (client || !file.endsWith('.test.ts')) assert.doesNotMatch(path, /^tests[/\\]/, edge);
      if (client && !file.endsWith('.test.ts')) assert.doesNotMatch(path, /^server[/\\]/, edge);
    }
  }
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

const frontendFeatures = new Set(['orders', 'crm', 'templates', 'overview', 'products', 'glossary', 'settings', 'share', 'chat', 'bots']);
const layerRank = {core: 0, shared: 1, feature: 2, app: 3};
const isTestOrFixture = file => /\.(?:test|fixture)\.tsx?$/.test(file);

function frontendLayer(file) {
  const norm = file.replaceAll('\\', '/');
  const parts = norm.split('/');
  if (parts[0] !== 'src') return '';
  if (parts.length === 2) {
    if (parts[1] === 'App.tsx' || parts[1] === 'main.tsx') return 'app';
    return isTestOrFixture(norm) ? '' : 'core';
  }
  if (parts[1] === 'app') return 'app';
  if (parts[1] === 'shared') return 'shared';
  if (frontendFeatures.has(parts[1])) return 'feature';
  return '';
}

function resolveFrontendModule(path, knownFiles) {
  const norm = path.replaceAll('\\', '/');
  const ext = extname(norm).toLowerCase();
  if (assetExtensions.has(ext)) return null;
  const candidates = [norm];
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') {
    const base = norm.slice(0, -ext.length);
    candidates.push(`${base}.ts`, `${base}.tsx`);
  } else if (ext === '.jsx') {
    const base = norm.slice(0, -ext.length);
    candidates.push(`${base}.tsx`, `${base}.ts`);
  } else if (!ext) {
    candidates.push(`${norm}.ts`, `${norm}.tsx`, `${norm}/index.ts`, `${norm}/index.tsx`);
  }
  for (const cand of candidates) if (knownFiles.has(cand)) return cand;
  return norm.startsWith('src/') ? {unresolved: norm} : null;
}

async function auditFrontendSources(allFiles, overrides = new Map()) {
  const known = new Set(allFiles);
  const violations = [];
  const runtimeEdges = new Map();
  const resolveList = async (file, runtimeOnly) => {
    const out = [];
    for (const raw of await localImports(file, runtimeOnly, overrides.get(file))) {
      const resolved = resolveFrontendModule(raw, known);
      if (!resolved) continue;
      if (typeof resolved === 'object') violations.push(`${file} → unresolved ${resolved.unresolved}`);
      else out.push(resolved);
    }
    return out;
  };
  for (const file of allFiles) {
    const from = frontendLayer(file);
    for (const dep of await resolveList(file, false)) {
      const to = frontendLayer(dep);
      if (from && to && layerRank[to] > layerRank[from]) violations.push(`${file} (${from}) → ${dep} (${to})`);
    }
    if (!isTestOrFixture(file)) runtimeEdges.set(file, await resolveList(file, true));
  }
  const cycles = [];
  const state = new Map();
  const visit = (node, stack) => {
    state.set(node, 1);
    stack.push(node);
    for (const next of runtimeEdges.get(node) ?? []) {
      if (state.get(next) === 1) cycles.push([...stack.slice(stack.indexOf(next)), next].join(' → '));
      else if (!state.get(next) && runtimeEdges.has(next)) visit(next, stack);
    }
    stack.pop();
    state.set(node, 2);
  };
  for (const node of runtimeEdges.keys()) if (!state.get(node)) visit(node, []);
  return {violations, cycles};
}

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
