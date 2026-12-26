import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, globSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, normalize} from 'node:path';
import {test} from 'node:test';
import {
  auditFrontendSources,
  auditImportBoundaries,
  auditRegisteredSrcDirs,
  localImports,
} from '../scripts/check-boundaries.mjs';
import {CORE_FILE_TEST_GLOBS, findRelatedTests, SHARED_CORE_FILES} from '../scripts/check-changed.mjs';
import {
  auditAgentsDocSize,
  auditCssHexRatchet,
  auditDecorativeEmojis,
  auditDesignAntiPatterns,
  auditDesignRatchet,
  auditFileHealthRatchet,
  auditUndefinedCssVars,
  auditUnusedCssClasses,
} from '../scripts/check-design-ratchet.mjs';
import {validatePrBody} from '../scripts/check-pr-body.mjs';
import {runOrcaSetup} from '../scripts/orca-setup.mjs';
import {renderSources} from '../server/render-service.ts';

const read = file => readFileSync(file, 'utf8');
const testPaths = pattern => globSync(pattern).map(path => path.replaceAll('\\', '/')).sort();

test('check:changed maps shared contracts to local tests and leaves full regression to CI', () => {
  const source = read('scripts/check-changed.mjs');
  assert.doesNotMatch(source, /npm run verify/);
  assert.equal(source.match(/NOTICE: .*npm run build.*npm run lint.*parallel CI/g)?.length, 2);
  for (const [file, pattern] of [
    ['src/bot-types.ts', 'src/bots/**/*.test.{ts,mjs}'],
    ['desktop/boundaries.mjs', 'desktop/*.test.mjs'],
  ]) {
    const expected = testPaths(pattern);
    assert.ok(expected.length);
    assert.deepEqual(findRelatedTests([file]), expected);
  }
  assert.ok(findRelatedTests(['src/prospect-rules.ts']).includes('src/prospect-rules.test.ts'));
  const contracts = Object.keys(CORE_FILE_TEST_GLOBS);
  assert.ok(contracts.every(file => SHARED_CORE_FILES.has(file)));
  assert.deepEqual(findRelatedTests(contracts).filter(file => file.startsWith('server/')), []);
});

test('Orca hooks reuse matching packages, protect the primary checkout and unlink safely', t => {
  assert.equal(read('orca.yaml').trim(), [
    'scripts:', '  setup: node scripts/orca-setup.mjs', '  archive: node scripts/orca-setup.mjs --archive',
  ].join('\n'));
  const dir = mkdtempSync(join(tmpdir(), 'orca-setup-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const primary = join(dir, 'primary');
  const cwd = join(dir, 'wt');
  const env = {ORCA_ROOT_PATH: primary};
  const installs = [];
  const options = {cwd, env, execute: (cmd, args, opts) => installs.push([cmd, ...args, opts.cwd])};
  for (const base of [primary, cwd]) {
    mkdirSync(join(base, 'desktop'), {recursive: true});
    execFileSync('git', ['init', '-q'], {cwd: base});
    writeFileSync(join(base, 'package-lock.json'), '{}');
    writeFileSync(join(base, 'desktop/package.json'), '{}');
    mkdirSync(join(base, 'tmp'));
  }
  runOrcaSetup({...options, cwd: primary});
  runOrcaSetup({...options, cwd: primary, archive: true});
  assert.ok(existsSync(join(primary, 'tmp')));
  mkdirSync(join(cwd, '.local/tmp'), {recursive: true});
  mkdirSync(join(cwd, '.local/pr-summaries'));
  const modules = ['node_modules', 'desktop/node_modules'];
  for (const path of modules) {
    mkdirSync(join(primary, path));
    writeFileSync(join(primary, path, 'sentinel'), path);
  }
  runOrcaSetup(options);
  runOrcaSetup(options);
  assert.deepEqual(installs, []);
  for (const path of modules) {
    assert.ok(lstatSync(join(cwd, path)).isSymbolicLink());
    assert.equal(read(join(cwd, path, 'sentinel')), path);
  }
  execFileSync(process.execPath, [join(process.cwd(), 'scripts/orca-setup.mjs'), '--archive'], {
    cwd, env: {...process.env, ...env},
  });
  for (const path of modules) {
    assert.equal(lstatSync(join(cwd, path), {throwIfNoEntry: false}), undefined);
    assert.equal(read(join(primary, path, 'sentinel')), path);
  }
  assert.ok(!existsSync(join(cwd, 'tmp')) && !existsSync(join(cwd, '.local/tmp')));
  assert.ok(existsSync(join(cwd, '.local/pr-summaries')));
  writeFileSync(join(cwd, 'package-lock.json'), '{"changed":true}');
  writeFileSync(join(cwd, 'desktop/package-lock.json'), '{}');
  runOrcaSetup(options);
  assert.deepEqual(installs, [['npm', 'ci', '--prefer-offline', '--no-audit', '--no-fund', cwd]]);
  for (const path of modules) assert.ok(!existsSync(join(cwd, path)));

  mkdirSync(join(cwd, 'node_modules'));
  mkdirSync(join(cwd, 'tmp'));
  writeFileSync(join(cwd, 'tmp/keep'), 'tracked');
  execFileSync('git', ['add', '-f', '--', 'tmp/keep'], {cwd});
  runOrcaSetup({...options, archive: true});
  assert.equal(read(join(cwd, 'tmp/keep')), 'tracked');
  assert.ok(existsSync(join(cwd, 'node_modules')));
});

test('CI gates auto-merge on seven jobs and assigns every root server test exactly once', () => {
  const workflow = read('.github/workflows/ci.yml');
  const jobs = ['container-build', 'verify-fast', 'verify-server-domains', 'verify-pdf-core', 'verify-pdf-seal', 'verify-browser', 'desktop-test'];
  const needs = workflow.split('\n  auto-merge:')[1].match(/needs: \[([^\]]+)\]/)[1].split(/,\s*/);
  assert.deepEqual(needs.sort(), jobs.sort());
  for (const job of jobs) assert.ok(workflow.includes(`\n  ${job}:\n`));
  const seal = workflow.split('\n  verify-pdf-seal:')[1].split('\n\n')[0].match(/--test-concurrency=2 (.*)/)[1].split(' ');
  assert.deepEqual(seal, ['server/seal-pdf.test.ts', 'server/seal-pdf-freeze.test.ts']);
  const core = workflow.split('\n  verify-pdf-core:')[1].split('\n\n')[0];
  const input = core.match(/<<'NODE'.*\n([\s\S]*?)\n +NODE/)[1];
  const files = execFileSync(process.execPath, ['--input-type=module'], {input, encoding: 'utf8'}).trim().split('\n');
  assert.deepEqual([...files, ...seal].sort(), testPaths('server/*.test.{ts,mjs}'));
});

test('documentation links resolve across root, docs, specs, tests, and local AGENTS.md', () => {
  const missing = [];
  for (const file of globSync(['*.md', '{docs,specs,tests}/**/*.md', '{desktop,server,src}/**/AGENTS.md'])) {
    for (const [, href] of read(file).matchAll(/\]\(([^\s)]+)\)/g)) {
      const path = decodeURIComponent(href.split(/[?#]/)[0]);
      if (!path || /^(?:\w+:|\/\/)/.test(path)) continue;
      if (!existsSync(join(dirname(file), path))) missing.push(`${file} → ${href}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('all src/ top-level directories are registered in frontend boundary checks', () => {
  assert.deepEqual(auditRegisteredSrcDirs(), []);
  const probe = auditRegisteredSrcDirs(['orders', 'unregistered-feature']);
  assert.ok(probe.some(v => v.includes('src/unregistered-feature/')), 'expected unregistered src/ dir violation');
});

test('PR description validator enforces the 4 required sections and rejects drift', () => {
  // Untouched template contains only HTML comment prompts, so it must fail all 4 sections.
  assert.equal(validatePrBody(read('.github/pull_request_template.md')).length, 4);
  const valid = '## Why · 意图\nFix bug.\n## What changed · 改动\nA -> B.\n## Risk & Rollback\nLow; revert.\n## Verification\nnpm run lint.';
  assert.deepEqual(validatePrBody(valid), []);
  const drifted = '## 概述\n自由发挥\n## 改动摘要\n改了东西';
  assert.equal(validatePrBody(drifted).length, 4);
  const hiddenInCommentsOrFence = [
    '<!--\n## Why\nfake\n## What changed\nfake\n-->',
    '```markdown',
    '## Risk & Rollback',
    'fake',
    '## Verification',
    'fake',
    '```',
  ].join('\n');
  assert.equal(validatePrBody(hiddenInCommentsOrFence).length, 4);
  const emptySection = '## Why\n<!-- comment only -->\n## What changed\nA\n## Risk & Rollback\nLow\n## Verification\nOK';
  assert.ok(validatePrBody(emptySection).some(e => e.includes('Empty required section: "## Why"')));
});

test('Node imports have extensions and browser modules stay inside the build inputs', async () => {
  assert.deepEqual(await auditImportBoundaries(), []);
  // Falsifiable negative probes: src/ (including tests) must never import tests/, even via TS import() type.
  const probe = await auditImportBoundaries(
    ['src/shared/ui.tsx'],
    new Map([['src/shared/ui.tsx', `${read('src/shared/ui.tsx')}\nimport '../../tests/freeze/helpers.ts';\n`]]),
  );
  assert.ok(probe.some(v => v.includes('Forbidden import of tests/')), 'expected src/ -> tests/ violation');
  const typeImportProbe = await auditImportBoundaries(
    ['src/shared/ui.tsx'],
    new Map([['src/shared/ui.tsx', `${read('src/shared/ui.tsx')}\nexport type Leak = import('../../tests/freeze/helpers.ts').Helper;\n`]]),
  );
  assert.ok(typeImportProbe.some(v => v.includes('Forbidden import of tests/')), 'expected TS import() type violation');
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

test('browser fixtures reject fixed ISO expiresAt values and allow relative deadlines', () => {
  const violations = auditDesignRatchet(new Map([
    ['tests/browser/fixed.mjs', "const preview = {expiresAt: '2026-01-01T00:00:00Z'};"],
    ['tests/browser/relative.mjs', 'const preview = {expiresAt: new Date(Date.now() + 60000).toISOString()};'],
  ]));
  assert.equal(violations.length, 1);
  assert.match(violations[0], /tests\/browser\/fixed\.mjs.*new Date\(Date\.now\(\) \+/);
});

test('design & redundancy ratchet enforces AGENTS <= 4KB, CSS tokens, zero emojis, and ceilings with falsifiable probes', () => {
  assert.deepEqual(auditDesignRatchet(), []);

  // Negative probes: each ratchet invariant must reject regressions.
  assert.ok(
    auditAgentsDocSize(new Map([['AGENTS.md', 'a'.repeat(4097)]])).length === 1,
    'expected AGENTS.md > 4KB violation',
  );
  assert.ok(
    auditUndefinedCssVars(new Map([['src/styles/theme/bots.css', `${read('src/styles/theme/bots.css')}\n.probe { color: var(--nonexistent-token); }\n`]]))
      .some(v => v.includes('--nonexistent-token')),
    'expected undefined CSS token violation',
  );
  assert.ok(
    auditDecorativeEmojis(new Map([['src/bots/BotsPage.tsx', `${read('src/bots/BotsPage.tsx')}\nconst x = '✨';\n`]]))
      .some(v => v.includes('src/bots/BotsPage.tsx')),
    'expected decorative emoji violation',
  );
  assert.ok(
    auditCssHexRatchet(new Map([['src/styles/theme/bots.css', `${read('src/styles/theme/bots.css')}\n.probe { color: #ff00aa; }\n`]]))
      .some(v => v.includes('src/styles/theme/bots.css')),
    'expected hardcoded hex ratchet violation',
  );
  assert.ok(
    auditUnusedCssClasses(new Map([['src/styles/theme/bots.css', `${read('src/styles/theme/bots.css')}\n.bots-dead-ghost-class { display: block; }\n`]]))
      .some(v => v.includes('bots-dead-ghost-class')),
    'expected unused CSS class ratchet violation',
  );
  assert.ok(
    auditFileHealthRatchet(new Map([['src/shared/utils.ts', 'export const x = 1;\n']]))
      .some(v => v.includes('src/shared/utils.ts')),
    'expected vague junk-drawer filename violation',
  );
  assert.ok(
    auditFileHealthRatchet(new Map([['src/bots/NewOversizedPanel.tsx', `${'export const a = 1;\n'.repeat(1005)}`]]))
      .some(v => v.includes('src/bots/NewOversizedPanel.tsx')),
    'expected new file > 1000 lines violation',
  );

  // R1 adversarial regression probes:
  // 1. CSS outside src/styles/ must be audited AND rejected as misplaced.
  const misplacedViolations = auditDesignRatchet(new Map([
    ['src/bots/review.css', '.review-probe { color: var(--missing-probe); background: #abc; }\n'],
  ]));
  assert.ok(misplacedViolations.some(v => v.includes('Stylesheet outside src/styles/')), 'expected misplaced CSS error');
  assert.ok(misplacedViolations.some(v => v.includes('--missing-probe')), 'expected undefined CSS var in src/bots/review.css');
  assert.ok(misplacedViolations.some(v => v.includes('Hardcoded hex color ratchet exceeded in src/bots/review.css')), 'expected hex violation in src/bots/review.css');

  // 2. Reading getPropertyValue('--missing-probe') must NOT count as defining it;
  //    CSS string literals & #id selectors must NOT false-positive.
  assert.ok(
    auditUndefinedCssVars(new Map([
      ['src/bots/BotsPage.tsx', `${read('src/bots/BotsPage.tsx')}\nconst x = getComputedStyle(document.body).getPropertyValue('--missing-probe');\n`],
      ['src/styles/theme/bots.css', `${read('src/styles/theme/bots.css')}\n.probe { color: var(--missing-probe); }\n`],
    ])).some(v => v.includes('--missing-probe')),
    'getPropertyValue must not define a CSS variable',
  );
  assert.deepEqual(
    auditUndefinedCssVars(new Map([
      ['src/styles/theme/probe-clean.css', 'button::after { content: "var(--missing-probe) #123"; }\n#abc { opacity: 1; }\n'],
    ])),
    [],
    'CSS string literal must not false-positive as undefined CSS var',
  );
  assert.deepEqual(
    auditCssHexRatchet(new Map([
      ['src/styles/theme/probe-clean.css', 'button::after { content: "var(--missing-probe) #123"; }\n#abc { opacity: 1; }\n'],
    ])),
    [],
    'CSS string literal and #id selector must not false-positive as hardcoded hex',
  );

  // 3. Token-boundary unused-CSS check catches prefix-colliding dead classes,
  //    while recognizing dynamic `estimate-${field}` class templates.
  assert.ok(
    auditUnusedCssClasses(new Map([
      ['src/bots/BotsPage.tsx', `${read('src/bots/BotsPage.tsx')}\nconst cls = 'review-probe-title';\n`],
      ['src/styles/theme/probe-dead.css', '.review-probe { display: block; }\n'],
    ])).some(v => v.includes('.review-probe')),
    'dead .review-probe must not be masked by review-probe-title',
  );
  assert.deepEqual(
    auditUnusedCssClasses(new Map([
      ['src/styles/theme/probe-est.css', '.estimate-rate { display: block; }\n'],
    ])),
    [],
    'dynamic estimate-${field} classes must be recognized as used',
  );

  // R2 adversarial regression probes:
  // 4. Ternary read `dark ? '--missing-probe' : '--other'` must NOT define a CSS var.
  assert.ok(
    auditDesignRatchet(new Map([
      ['src/bots/ReviewProbe.tsx', "export const v = (dark: boolean) => getComputedStyle(document.body).getPropertyValue(dark ? '--missing-probe' : '--other');\n"],
      ['src/styles/review-probe.css', 'button { color: var(--missing-probe); }\n'],
    ])).some(v => v.includes('--missing-probe')),
    'ternary read must not mask undefined CSS var',
  );
  // 5. Nested @media inside a rule must still audit direct declarations for vars and hex.
  const nestedMediaViolations = auditDesignRatchet(new Map([
    ['src/styles/review-nested.css', 'button { @media (min-width: 1px) { color: var(--missing-probe); background: #abc; } }\n'],
  ]));
  assert.ok(nestedMediaViolations.some(v => v.includes('--missing-probe')), 'nested @media must catch undefined CSS var');
  assert.ok(nestedMediaViolations.some(v => v.includes('Hardcoded hex color ratchet exceeded in src/styles/review-nested.css')), 'nested @media must catch hardcoded hex');
  // 6. Underscore-prefixed `_review-probe` must NOT mask dead `.review-probe`.
  assert.ok(
    auditDesignRatchet(new Map([
      ['src/bots/ReviewProbe.tsx', 'export const x = <div className="_review-probe"/>;\n'],
      ['src/styles/review-under.css', '.review-probe { display: none; }\n'],
    ])).some(v => v.includes('.review-probe')),
    'underscore-prefixed token must not mask dead CSS class',
  );

  // M2 probes: DESIGN.md section 5 items 8 & 9 (narrow-sidebar fixed intent pills & fake auto-outreach).
  assert.deepEqual(auditDesignAntiPatterns(), []);
  assert.ok(
    auditDesignAntiPatterns(new Map([
      ['src/chat/ProbePanel.tsx', 'const COPILOT_QUICK_INTENTS = ["a"];\n'],
    ])).some(v => v.includes('narrow-sidebar fixed intent pills')),
    'expected narrow-sidebar fixed intent pills violation',
  );
  assert.ok(
    auditDesignAntiPatterns(new Map([
      ['src/prospecting/ProbeOutreach.tsx', 'export const label = "一键自动发信";\n'],
    ])).some(v => v.includes('fake auto-outreach')),
    'expected fake auto-outreach violation',
  );
  assert.deepEqual(
    auditDesignAntiPatterns(new Map([
      ['src/prospecting/CleanOutreach.tsx', 'export const label = "保存内部草稿 · 登记为已手工联系";\n'],
    ])),
    [],
    'clean manual outreach copy must pass anti-pattern audit',
  );
});
