#!/usr/bin/env node
import {globSync, readdirSync, readFileSync} from 'node:fs';
import {dirname, extname, join, normalize, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseSync, transformWithOxc} from 'vite';

const read = file => readFileSync(file, 'utf8');
export const assetExtensions = new Set([
  '.css', '.json', '.md', '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.pdf',
]);
export const frontendFeatures = new Set([
  'orders', 'crm', 'itineraries', 'templates', 'overview', 'products', 'glossary', 'settings', 'share', 'chat', 'bots', 'kb', 'prospecting', 'trade-guide',
]);
export const knownSrcDirs = new Set(['app', 'shared', 'styles', 'fixtures', ...frontendFeatures]);
const layerRank = {core: 0, shared: 1, feature: 2, app: 3};
const isTestOrFixture = file => /\.(?:test|fixture)\.tsx?$/.test(file);

export function auditRegisteredSrcDirs(
  dirs = readdirSync('src', {withFileTypes: true}).filter(d => d.isDirectory()).map(d => d.name),
) {
  const unregistered = [];
  for (const dir of dirs) {
    if (!knownSrcDirs.has(dir)) {
      unregistered.push(`Unregistered src/ directory: src/${dir}/ (register in scripts/check-boundaries.mjs)`);
    }
  }
  return unregistered.sort();
}

function collectTypeImportSpecifiers(root) {
  const found = [];
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      for (const item of node) stack.push(item);
      continue;
    }
    if (node.type === 'TSImportType') {
      const value = node.source?.value ?? node.argument?.literal?.value ?? node.argument?.value;
      if (typeof value === 'string') found.push(value);
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') stack.push(value);
    }
  }
  return found;
}

export function extractLocalSpecifiers(file, source) {
  const {program, module, errors} = parseSync(file, source);
  if (errors.length) {
    throw new Error(`Parse failed for ${file}: ${errors.map(e => e.message).join('; ')}`);
  }
  const specifiers = [
    ...program.body
      .filter(n => (n.type === 'ImportDeclaration' || n.type === 'ExportNamedDeclaration' || n.type === 'ExportAllDeclaration') && n.source?.value)
      .map(n => n.source.value),
    ...module.dynamicImports.map(({moduleRequest: {start, end}}) => source.slice(start + 1, end - 1)),
    ...collectTypeImportSpecifiers(program),
  ];
  return specifiers
    .map(spec => spec.split(/[?#]/)[0])
    .filter(spec => spec.startsWith('.') || /^\/(?:src|server|tests)\//.test(spec))
    .map(spec => (spec.startsWith('/') ? normalize(spec.slice(1)) : join(dirname(file), spec)));
}

export async function localImports(file, runtimeOnly = false, sourceOverride) {
  const source = sourceOverride ?? read(file);
  if (!runtimeOnly) return extractLocalSpecifiers(file, source);
  const {code} = await transformWithOxc(source, file, {typescript: {onlyRemoveTypeImports: true}});
  return extractLocalSpecifiers(file.replace(/\.tsx?$/, '.js'), code);
}

export async function auditImportBoundaries(files = globSync('{src,server}/**/*.{ts,tsx}'), overrides = new Map()) {
  const violations = [];
  for (const rawFile of files) {
    const file = rawFile.replaceAll('\\', '/');
    for (const target of await localImports(file, false, overrides.get(file))) {
      const norm = target.replaceAll('\\', '/');
      const edge = `${file} → ${norm}`;
      if (file.endsWith('.ts') && !extname(norm)) {
        violations.push(`Missing extension in Node TS import: ${edge}`);
      }
      const inSrc = file.startsWith('src/');
      if (inSrc || !file.endsWith('.test.ts')) {
        if (/^tests\//.test(norm)) violations.push(`Forbidden import of tests/: ${edge}`);
      }
      if (inSrc && !file.endsWith('.test.ts')) {
        if (/^server\//.test(norm)) violations.push(`Forbidden client import of server/: ${edge}`);
      }
    }
  }
  return violations;
}

export function frontendLayer(file) {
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

export async function auditFrontendSources(allFiles, overrides = new Map()) {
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
      if (from && to && layerRank[to] > layerRank[from]) {
        violations.push(`${file} (${from}) → ${dep} (${to})`);
      }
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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const onlyImports = process.argv.includes('--imports-only');
  const files = globSync('{src,server}/**/*.{ts,tsx}').map(f => f.replaceAll('\\', '/')).sort();
  const importViolations = await auditImportBoundaries(files);
  const srcDirViolations = onlyImports ? [] : auditRegisteredSrcDirs();
  const srcFiles = files.filter(f => f.startsWith('src/'));
  const layerResult = onlyImports ? {violations: [], cycles: []} : await auditFrontendSources(srcFiles);
  const allErrors = [
    ...importViolations,
    ...srcDirViolations,
    ...layerResult.violations.map(v => `Layer violation: ${v}`),
    ...layerResult.cycles.map(c => `Runtime cycle: ${c}`),
  ];
  if (allErrors.length) {
    for (const err of allErrors) console.error(`FAIL ${err}`);
    process.exit(1);
  }
  console.log(
    `OK boundaries clean (${files.length} files checked; src/ -> tests/ forbidden${onlyImports ? '' : ', frontend layers & runtime cycles verified'})`,
  );
}
