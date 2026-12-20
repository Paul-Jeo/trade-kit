import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fixture = new URL('../tests/translation/unit-isolation.ts', import.meta.url).href;
function run(source: string, env = process.env) {
  return spawnSync(process.execPath, ['--experimental-strip-types', '--input-type=module', '--eval', source], { env, encoding: 'utf8', timeout: 10000 });
}

test('translation fixture overrides inherited keys and config paths before provider imports', () => {
  const dir = mkdtempSync(join(tmpdir(), 'translation-inherited-'));
  try {
    const config = join(dir, 'translation.json');
    writeFileSync(config, JSON.stringify({ apiKey: 'inherited-primary' }));
    const result = run(`
      import ${JSON.stringify(fixture)};
      import {test} from 'node:test';
      import assert from 'node:assert/strict';
      import {apiKey} from ${JSON.stringify(new URL('./gemini.ts', import.meta.url).href)};
      test('isolated', async () => {
        assert.equal(await apiKey(), 'synthetic-unit-key');
        delete process.env.QUOTE_TRANSLATION_API_KEY;
        assert.equal(await apiKey(), '');
      });
    `, { ...process.env, QUOTE_TRANSLATION_API_KEY: 'inherited-env-key', QUOTE_TRANSLATION_API_CONFIG: config });
    assert.equal(result.status, 0, result.stdout + result.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unmocked fetch fails a translation test even when its rejection is caught', () => {
  const result = run(`
    import ${JSON.stringify(fixture)};
    import {test} from 'node:test';
    test('missing mock', async () => { try { await fetch('https://example.invalid/'); } catch {} });
  `);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /Translation test attempted an unmocked fetch/);
});
