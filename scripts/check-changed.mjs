#!/usr/bin/env node
import {existsSync, globSync} from 'node:fs';
import {dirname, extname, join, basename, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';

const orders = 'src/orders/**/*.test.{ts,mjs}';
const templates = 'src/templates/**/*.test.{ts,mjs}';
const bots = 'src/bots/**/*.test.{ts,mjs}';
const prospecting = 'src/prospecting/**/*.test.{ts,mjs}';

export const CORE_FILE_TEST_GLOBS = {
  'src/domain.ts': orders,
  'src/documents.ts': orders,
  'src/companies.ts': orders,
  'src/company-templates.ts': orders,
  'src/template-validation.ts': templates,
  'src/template-contract-clauses.ts': templates,
  'src/template-modern-builtins.ts': templates,
  'src/template-builtins.ts': templates,
  'src/template-context.ts': templates,
  'src/template-engine.ts': templates,
  'src/template-browser-preview.ts': templates,
  'src/localization.ts': orders,
  'src/crm-domain.ts': 'src/crm/**/*.test.{ts,mjs}',
  'src/itinerary-types.ts': 'src/itineraries/**/*.test.{ts,mjs}',
  'src/overview-domain.ts': 'src/overview/**/*.test.{ts,mjs}',
  'src/bot-types.ts': bots,
  'src/bot-grants.ts': bots,
  'src/bot-tools.ts': bots,
  'src/bot-orchestration-types.ts': bots,
  'src/chat-types.ts': 'src/chat/**/*.test.{ts,mjs}',
  'src/kb-types.ts': 'src/kb/**/*.test.{ts,mjs}',
  'src/prospect-types.ts': prospecting,
  'src/prospect-rules.ts': prospecting,
  'src/internal-im-domain.ts': 'src/settings/**/*.test.{ts,mjs}',
  'desktop/boundaries.mjs': 'desktop/*.test.mjs',
};

export const SHARED_CORE_FILES = new Set([
  ...Object.keys(CORE_FILE_TEST_GLOBS),
  'server/store.ts',
  'server/migrations.sql',
  'server/api-registry.ts',
  'server/render-service.ts',
  'server/render-input.ts',
  'server/pdf/render.py',
  'server/pdf/contract-clauses.json',
  'server/pdf/order-labels.json',
  'desktop/preload.cjs',
  'package.json',
  'package-lock.json',
  'tsconfig.json',
  'server/tsconfig.json',
  'vite.config.ts',
  'Dockerfile',
  'compose.yaml',
]);

function gitLines(gitArgs) {
  const res = spawnSync('git', ['-c', 'core.quotepath=false', ...gitArgs], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (res.status !== 0) {
    throw new Error(`git ${gitArgs.join(' ')} failed: ${res.stderr.trim()}`);
  }
  return res.stdout.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}

function collectChangedFiles(baseRef) {
  const files = new Set();
  if (baseRef) {
    // Compare merge-base against the live working tree (tracked + staged) so uncommitted edits are never missed.
    const mergeBase = gitLines(['merge-base', baseRef, 'HEAD'])[0] || baseRef;
    for (const f of gitLines(['diff', '--name-only', mergeBase])) files.add(f);
  } else {
    for (const f of gitLines(['diff', '--name-only', 'HEAD'])) files.add(f);
    for (const f of gitLines(['diff', '--cached', '--name-only'])) files.add(f);
  }
  for (const f of gitLines(['ls-files', '--others', '--exclude-standard'])) files.add(f);
  return [...files].map(f => f.replaceAll('\\', '/')).sort();
}

export function findRelatedTests(changedFiles) {
  const tests = new Set();
  const patterns = new Set();
  for (const file of changedFiles) {
    if (!existsSync(file)) continue;
    if (/\.test\.(?:ts|mjs)$/.test(file)) {
      tests.add(file);
      continue;
    }
    if (file === 'desktop/preload.cjs') {
      for (const cand of ['desktop/desktop.test.mjs', 'desktop/build.test.mjs']) {
        if (existsSync(cand)) tests.add(cand);
      }
      continue;
    }
    const ext = extname(file);
    if (!['.ts', '.tsx', '.js', '.mjs', '.cjs'].includes(ext)) continue;
    const stem = basename(file, ext);
    const dir = dirname(file);
    let matchedDirect = false;
    for (const cand of [join(dir, `${stem}.test.ts`), join(dir, `${stem}.test.mjs`)]) {
      const norm = cand.replaceAll('\\', '/');
      if (existsSync(norm)) {
        tests.add(norm);
        matchedDirect = true;
      }
    }
    const pattern = CORE_FILE_TEST_GLOBS[file];
    if (pattern) {
      patterns.add(pattern);
    } else if (!matchedDirect && /^(src|server|desktop|ops)\//.test(file) && dir !== 'server' && dir !== 'src') {
      patterns.add(`${dir}/*.test.{ts,mjs}`);
    }
  }
  for (const pattern of patterns) {
    for (const path of globSync(pattern)) tests.add(path.replaceAll('\\', '/'));
  }
  return [...tests].sort();
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const baseIdx = args.indexOf('--base');
  const baseRef = baseIdx >= 0 ? args[baseIdx + 1] : null;
  if (baseIdx >= 0 && !baseRef) {
    console.error('Usage: node scripts/check-changed.mjs [--base <git-ref>] [--dry-run]');
    process.exit(2);
  }

  function runStep(label, command, commandArgs, envOverrides = {}) {
    console.log(`\n==> ${label}`);
    if (dryRun) {
      console.log(`  [dry-run] ${command} ${commandArgs.join(' ')}`);
      return;
    }
    const res = spawnSync(command, commandArgs, {
      stdio: 'inherit',
      env: {...process.env, LC_ALL: process.env.LC_ALL || 'en_US.UTF-8', ...envOverrides},
    });
    if (res.error) throw res.error;
    if (res.status !== 0) process.exit(res.status ?? 1);
  }

  const changed = collectChangedFiles(baseRef);
  if (!changed.length) {
    console.log('check:changed: working tree has no changed files.');
    process.exit(0);
  }

  console.log(`check:changed: ${changed.length} changed file(s)${baseRef ? ` (vs ${baseRef})` : ''}`);

  const escalateHits = changed.filter(f => SHARED_CORE_FILES.has(f));
  if (escalateHits.length) {
    console.log(`NOTICE: shared contract/core files changed (${escalateHits.join(', ')}). Run targeted domain tests, npm run build and npm run lint locally. Leave full regression to parallel CI. Do not run full npm test locally.`);
  }

  const hasCode = changed.some(f => /^(?:src|server)\//.test(f) && /\.(?:ts|tsx)$/.test(f));
  const hasDocs = changed.some(f => f.endsWith('.md'));
  const hasBoundaryCode = hasCode || changed.includes('scripts/check-boundaries.mjs') || changed.includes('tests/project.test.mjs');
  const hasSrc = changed.some(f => f.startsWith('src/') && /\.(?:ts|tsx)$/.test(f));
  const hasServer = changed.some(f => f.startsWith('server/') && /\.(?:ts|tsx)$/.test(f));
  const hasTests = changed.some(
    f => (f.startsWith('tests/') && /\.(?:ts|tsx|mjs)$/.test(f)) || (f.startsWith('server/') && /\.test\.ts$/.test(f)),
  );
  const hasScripts = changed.some(f => f.startsWith('scripts/') && /\.(?:js|mjs)$/.test(f));
  const hasPdfAssets = changed.some(f => f.startsWith('server/pdf/'));
  const hasStyles = changed.some(f => f.startsWith('src/') && f.endsWith('.css'));
  const hasDesignScope =
    hasSrc ||
    hasStyles ||
    changed.includes('AGENTS.md') ||
    changed.includes('scripts/check-design-ratchet.mjs');

  const runProjectLint =
    hasDocs ||
    hasPdfAssets ||
    changed.includes('tests/project.test.mjs') ||
    changed.includes('scripts/check-pr-body.mjs') ||
    changed.includes('scripts/check-design-ratchet.mjs') ||
    changed.includes('server/render-service.ts');

  if (hasPdfAssets) {
    console.log('NOTICE: server/pdf/ files changed. Run targeted PDF tests, npm run build and npm run lint locally. Leave full PDF and freeze regression to parallel CI.');
  }
  if (hasStyles) {
    console.log('NOTICE: CSS files changed. Check light/dark mode and responsive layout (1440px / 54px / 390px) per DESIGN.md.');
  }

  runStep('git diff whitespace check', 'git', ['diff', '--check', baseRef || 'HEAD']);

  if (hasScripts) {
    for (const s of changed.filter(f => f.startsWith('scripts/') && /\.(?:js|mjs)$/.test(f) && existsSync(f))) {
      runStep(`syntax check ${s}`, process.execPath, ['--check', s]);
    }
  }

  if (runProjectLint) {
    runStep('project lint (doc links, boundaries, design ratchet, PDF fingerprint)', process.execPath, ['--test', 'tests/project.test.mjs']);
  } else {
    if (hasBoundaryCode) {
      runStep('boundary & layer check', process.execPath, ['scripts/check-boundaries.mjs']);
    }
    if (hasDesignScope) {
      runStep('design & redundancy ratchet check', process.execPath, ['scripts/check-design-ratchet.mjs']);
    }
  }

  const tscScript = join('node_modules', 'typescript', 'bin', 'tsc');
  if (hasSrc) runStep('typecheck frontend (tsconfig.json)', process.execPath, [tscScript, '-p', 'tsconfig.json']);
  if (hasServer) runStep('typecheck server (server/tsconfig.json)', process.execPath, [tscScript, '-p', 'server/tsconfig.json']);
  if (hasTests) runStep('typecheck tests (tests/tsconfig.json)', process.execPath, [tscScript, '-p', 'tests']);

  const relatedTests = findRelatedTests(changed).filter(t => !(runProjectLint && t === 'tests/project.test.mjs'));
  if (relatedTests.length) {
    runStep(
      `targeted tests (${relatedTests.length} file${relatedTests.length === 1 ? '' : 's'})`,
      process.execPath,
      ['--experimental-strip-types', '--test', ...relatedTests],
    );
  } else {
    console.log('\n==> targeted tests: none mapped directly to changed files.');
  }

  console.log('\ncheck:changed: PASS');
}
