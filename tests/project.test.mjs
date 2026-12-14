import assert from 'node:assert/strict';
import {existsSync, globSync, readFileSync} from 'node:fs';
import {dirname, extname, join, normalize} from 'node:path';
import {test} from 'node:test';
import {parseSync} from 'vite';
import {renderSources} from '../server/render-service.ts';

const read = file => readFileSync(file, 'utf8');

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

function localImports(file, runtimeOnly = false) {
  const source = read(file);
  const {module, errors} = parseSync(file, source);
  assert.deepEqual(errors, [], file);
  const needed = entry => !runtimeOnly || !entry.isType;
  const imports = [
    ...module.staticImports.filter(i => !i.entries.length || i.entries.some(needed)).map(i => i.moduleRequest.value),
    ...module.staticExports.flatMap(e => e.entries.filter(needed).map(i => i.moduleRequest?.value)),
    ...module.dynamicImports.map(({moduleRequest: {start, end}}) => source.slice(start + 1, end - 1)),
  ];
  return imports.filter(path => path?.startsWith('.')).map(path => join(dirname(file), path));
}

test('Node imports have extensions and browser modules stay inside the build inputs', () => {
  for (const file of globSync('{src,server}/**/*.{ts,tsx}')) {
    for (const path of localImports(file)) {
      const edge = `${file} → ${path}`;
      if (file.endsWith('.ts')) assert.ok(extname(path), edge);
      const client = file.startsWith('src');
      if (client || !file.endsWith('.test.ts')) assert.doesNotMatch(path, /^tests[/\\]/, edge);
      if (client && !file.endsWith('.test.ts')) assert.doesNotMatch(path, /^server[/\\]/, edge);
    }
  }
});

test('PDF cache fingerprint covers rendering dependencies', () => {
  const covered = new Set(renderSources.map(normalize));
  // Database access and HTTP errors do not shape the document.
  const boundary = new Set(['server/store.ts', 'server/api-error.ts'].map(normalize));
  const modules = new Set(['server/render-service.ts', 'server/storage/quote-content.ts'].map(normalize));
  for (const file of modules) {
    assert.ok(covered.has(file), `Missing PDF fingerprint input: ${file}`);
    for (const dep of localImports(file, true)) if (!boundary.has(dep)) modules.add(dep);
  }
});
