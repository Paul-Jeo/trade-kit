#!/usr/bin/env node
import {existsSync, globSync, readFileSync} from 'node:fs';
import {basename, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseSync} from 'vite';

export const AGENTS_MAX_BYTES = 4096;
export const DEFAULT_MAX_FILE_LINES = 1000;

export const TOKEN_PALETTE_FILES = new Set([
  'src/styles/theme/tokens.css',
  'src/styles/theme/semantic-palette.css',
]);

export const JUNK_DRAWER_FILENAMES = new Set([
  'utils.ts', 'utils.tsx',
  'helpers.ts', 'helpers.tsx',
  'common.ts', 'common.tsx',
  'misc.ts', 'misc.tsx',
]);

// Decorative AI emojis prohibited in product UI sources per DESIGN.md section 5.
export const DECORATIVE_EMOJI_RE = /[✦✨🚀🤖🔥💡🎉⚡🎯📌🛠🧠💪👏🙌🌟⭐🔮🎨🥳]/gu;

// Narrow sidebar fixed intent pills & fake auto-outreach patterns prohibited per DESIGN.md section 5 items 8 & 9.
export const FORBIDDEN_NARROW_PILL_RE = /\b(?:COPILOT_QUICK_INTENTS|chat-rp-intent-pills?)\b/;
export const FORBIDDEN_AUTO_OUTREACH_RE = /一键自动发信|自动发送开发信|批量自动群发|自动群发开发信/;

// Legacy per-file ceilings (ratchet: only decrease over time, never increase; unlisted/new files default to 0).
export const LEGACY_CSS_HEX_CEILING = {
  'src/styles/base.css': 400,
  'src/styles/chat.css': 75,
  'src/styles/library.css': 41,
  'src/styles/theme/bots.css': 1,
  'src/styles/theme/controls.css': 2,
  'src/styles/theme/preview.css': 4,
  'src/styles/theme/share.css': 26,
  'src/styles/theme/shell.css': 2,
  'src/styles/theme/templates.css': 12,
  'src/styles/workbench.css': 263,
};

export const LEGACY_UNUSED_CSS_CLASS_CEILING = {
  'src/styles/base.css': 163,
  'src/styles/chat.css': 4,
  'src/styles/library.css': 2,
  'src/styles/theme/overview.css': 3,
  'src/styles/theme/preview.css': 4,
  'src/styles/theme/products.css': 5,
  'src/styles/theme/responsive.css': 2,
  'src/styles/theme/semantic-palette.css': 1,
  'src/styles/theme/settings.css': 10,
  'src/styles/theme/shell.css': 26,
  'src/styles/theme/tokens.css': 2,
  'src/styles/workbench.css': 114,
};

// Legacy ceilings for existing >1000-line source files (tight headroom for bug fixes; blocks feature dumping).
export const LEGACY_FILE_LINE_CEILING = {
  'src/bot-tools.ts': 1850,
  'src/bot-types.ts': 1200,
  'src/bots/BotSettingsView.tsx': 3800,
  'src/bots/BotsPage.tsx': 4300,
  'src/bots/NeedsYou.tsx': 1100,
  'src/bots/ProviderAccountsSettings.tsx': 1550,
  'src/bots/bots-layout.ts': 1100,
  'src/chat/ChatCrmSection.tsx': 1150,
  'src/chat/ChatPage.tsx': 4200,
  'src/chat/ChatRightPanel.tsx': 2400,
  'src/kb/KnowledgeBasePage.tsx': 1500,
  'src/shared/bot-desktop-client.ts': 2150,
  'src/shared/bots-client.ts': 1350,
  'src/styles/chat.css': 5100,
  'src/styles/kb.css': 1450,
  'src/styles/theme/bots.css': 5650,
  'src/styles/theme/shell.css': 1550,
  'src/styles/theme/templates.css': 1150,
};

const isTestOrFixture = file => /\.(?:test|fixture)\.tsx?$/.test(file);

function readFile(file, overrides) {
  if (overrides?.has(file)) return overrides.get(file);
  return readFileSync(file, 'utf8');
}

function listCssFiles(overrides) {
  const set = new Set(globSync('src/**/*.css').map(f => f.replaceAll('\\', '/')));
  if (overrides) {
    for (const f of overrides.keys()) {
      if (f.startsWith('src/') && f.endsWith('.css')) set.add(f);
    }
  }
  return [...set].sort();
}

function listSrcCodeFiles(overrides) {
  const set = new Set(
    globSync('src/**/*.{ts,tsx}')
      .map(f => f.replaceAll('\\', '/'))
      .filter(f => !isTestOrFixture(f)),
  );
  if (overrides) {
    for (const f of overrides.keys()) {
      if (f.startsWith('src/') && /\.(?:ts|tsx)$/.test(f) && !isTestOrFixture(f)) set.add(f);
    }
  }
  return [...set].sort();
}

function countLines(text) {
  if (!text) return 0;
  return text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length;
}

/**
 * Single-pass CSS tokenizer separating selectors from declaration blocks while
 * stripping comments and quoted strings (so string literals & #id selectors never false-positive).
 */
export function parseCssStructure(css) {
  const selectors = [];
  const declarations = [];
  const stack = [];
  let buf = '';
  let i = 0;

  while (i < css.length) {
    const ch = css[i];
    const next = css[i + 1];

    // Skip block comments
    if (ch === '/' && next === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? css.length : end + 2;
      continue;
    }

    // Replace quoted strings with empty placeholder so content: "var(--x) #123" is never parsed as tokens
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i++;
      while (i < css.length) {
        if (css[i] === '\\') {
          i += 2;
          continue;
        }
        if (css[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      buf += '""';
      continue;
    }

    if (ch === '{') {
      const header = buf.trim();
      const inRule = stack.includes('rule');
      const inSkip = stack.includes('skip');
      if (/^@(?:media|supports|container|layer|document)\b/i.test(header)) {
        stack.push('group');
      } else if (/^@keyframes\b/i.test(header)) {
        stack.push('skip');
      } else {
        if (inRule) {
          // Flush any preceding declarations before entering a nested rule
          const cut = buf.lastIndexOf(';');
          if (cut >= 0) {
            declarations.push(buf.slice(0, cut + 1));
            const nestedHeader = buf.slice(cut + 1).trim();
            if (!inSkip && nestedHeader) selectors.push(nestedHeader);
          } else if (!inSkip && header) {
            selectors.push(header);
          }
        } else if (!inSkip && header) {
          selectors.push(header);
        }
        stack.push('rule');
      }
      buf = '';
      i++;
      continue;
    }

    if (ch === '}') {
      const kind = stack.pop();
      if ((kind === 'rule' || (kind === 'group' && stack.includes('rule'))) && buf.trim()) {
        declarations.push(buf);
      }
      buf = '';
      i++;
      continue;
    }

    if (ch === ';' && !stack.includes('rule')) {
      buf = '';
      i++;
      continue;
    }

    buf += ch;
    i++;
  }

  return {selectors, declarationText: declarations.join('\n')};
}

export function extractSelectorClasses(css) {
  const {selectors} = parseCssStructure(css);
  const classes = new Set();
  for (const sel of selectors) {
    for (const m of sel.matchAll(/\.([a-zA-Z][a-zA-Z0-9_-]*)/g)) {
      const cls = m[1];
      if (cls.startsWith('is-') || cls.startsWith('has-')) continue;
      classes.add(cls);
    }
  }
  return classes;
}

export function extractDynamicClassPrefixes(tsSource) {
  const prefixes = new Set();
  // Match template literals used in className={...} or classList calls (e.g. `form-field estimate-${field}`).
  for (const m of tsSource.matchAll(/className\s*=\s*\{([^}]*`[^`]*`[^}]*)\}/g)) {
    for (const tmpl of m[1].matchAll(/`([^`]*)`/g)) {
      for (const p of tmpl[1].matchAll(/(?:^|[\s"'`])([a-zA-Z][a-zA-Z0-9_-]*-)\$\{/g)) {
        prefixes.add(p[1]);
      }
    }
  }
  for (const m of tsSource.matchAll(/classList\.(?:add|remove|toggle)\(\s*`([^`]*)`/g)) {
    for (const p of m[1].matchAll(/(?:^|\s)([a-zA-Z][a-zA-Z0-9_-]*-)\$\{/g)) {
      prefixes.add(p[1]);
    }
  }
  return prefixes;
}

export function auditAgentsDocSize(overrides = new Map()) {
  const content = readFile('AGENTS.md', overrides).replace(/\r\n/g, '\n');
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > AGENTS_MAX_BYTES) {
    return [`AGENTS.md exceeds ${AGENTS_MAX_BYTES} bytes (${bytes} bytes); move details to docs/agents-md-refs/ or local AGENTS.md`];
  }
  return [];
}

function collectAssignedCssVarsFromAst(file, src, defined) {
  if (!src.includes('--')) return;
  const {program, errors} = parseSync(file, src);
  if (errors.length) return;
  const stack = [program];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node)) {
      for (const item of node) stack.push(item);
      continue;
    }
    if (
      node.type === 'Property' &&
      !node.computed &&
      node.key?.type === 'Literal' &&
      typeof node.key.value === 'string' &&
      /^--[a-zA-Z0-9_-]+$/.test(node.key.value)
    ) {
      defined.add(node.key.value);
    } else if (
      node.type === 'CallExpression' &&
      node.callee?.type === 'MemberExpression' &&
      !node.callee.computed &&
      node.callee.property?.name === 'setProperty' &&
      node.arguments?.[0]?.type === 'Literal' &&
      typeof node.arguments[0].value === 'string' &&
      /^--[a-zA-Z0-9_-]+$/.test(node.arguments[0].value)
    ) {
      defined.add(node.arguments[0].value);
    }
    for (const val of Object.values(node)) {
      if (val && typeof val === 'object') stack.push(val);
    }
  }
}

export function auditUndefinedCssVars(overrides = new Map()) {
  const cssFiles = listCssFiles(overrides);
  const srcFiles = listSrcCodeFiles(overrides);
  const defined = new Set();
  const parsedByFile = new Map();

  for (const file of cssFiles) {
    const parsed = parseCssStructure(readFile(file, overrides));
    parsedByFile.set(file, parsed);
    for (const m of parsed.declarationText.matchAll(/(?:^|[;\s])(--[a-zA-Z0-9_-]+)\s*:/gm)) {
      defined.add(m[1]);
    }
  }
  for (const file of srcFiles) {
    collectAssignedCssVarsFromAst(file, readFile(file, overrides), defined);
  }

  const violations = [];
  for (const file of cssFiles) {
    const {declarationText} = parsedByFile.get(file);
    const seen = new Set();
    for (const m of declarationText.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(,|\))/g)) {
      const name = m[1];
      const hasFallback = m[2] === ',';
      if (!hasFallback && !defined.has(name) && !seen.has(name)) {
        seen.add(name);
        violations.push(`Undefined CSS token without fallback in ${file}: var(${name}) (define in tokens.css or use an existing token)`);
      }
    }
  }
  return violations.sort();
}

export function auditDecorativeEmojis(overrides = new Map()) {
  const srcFiles = listSrcCodeFiles(overrides);
  const violations = [];
  for (const file of srcFiles) {
    const lines = readFile(file, overrides).split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const matches = lines[i].match(DECORATIVE_EMOJI_RE);
      if (matches) {
        violations.push(`Forbidden decorative emoji in ${file}:${i + 1} (${[...new Set(matches)].join(' ')}); use Phosphor Icons per DESIGN.md`);
      }
    }
  }
  return violations;
}

export function auditCssHexRatchet(overrides = new Map()) {
  const cssFiles = listCssFiles(overrides);
  const violations = [];
  for (const file of cssFiles) {
    if (TOKEN_PALETTE_FILES.has(file)) continue;
    const {declarationText} = parseCssStructure(readFile(file, overrides));
    const stripped = declarationText.replace(/url\([^)]*\)/g, '');
    const count = [...stripped.matchAll(/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g)].length;
    const limit = LEGACY_CSS_HEX_CEILING[file] ?? 0;
    if (count > limit) {
      violations.push(
        `Hardcoded hex color ratchet exceeded in ${file}: ${count} > ceiling ${limit} (use CSS tokens in src/styles/theme/tokens.css)`,
      );
    }
  }
  return violations.sort();
}

export function auditUnusedCssClasses(overrides = new Map()) {
  const cssFiles = listCssFiles(overrides);
  const srcFiles = listSrcCodeFiles(overrides);
  const indexHtml = existsSync('index.html') ? readFile('index.html', overrides) : '';
  const usedTokens = new Set();
  const dynamicPrefixes = new Set();

  const collectTokens = text => {
    for (const m of text.matchAll(/[a-zA-Z_][a-zA-Z0-9_-]*/g)) usedTokens.add(m[0]);
  };
  collectTokens(indexHtml);
  for (const file of srcFiles) {
    const src = readFile(file, overrides);
    collectTokens(src);
    for (const prefix of extractDynamicClassPrefixes(src)) dynamicPrefixes.add(prefix);
  }
  const prefixList = [...dynamicPrefixes];

  const violations = [];
  for (const file of cssFiles) {
    const classes = extractSelectorClasses(readFile(file, overrides));
    const unused = [...classes]
      .filter(cls => !usedTokens.has(cls) && !prefixList.some(prefix => cls.startsWith(prefix)))
      .sort();
    const limit = LEGACY_UNUSED_CSS_CLASS_CEILING[file] ?? 0;
    if (unused.length > limit) {
      const sample = unused.slice(0, 6).map(c => `.${c}`).join(', ');
      violations.push(
        `Unused CSS class ratchet exceeded in ${file}: ${unused.length} > ceiling ${limit} (e.g. ${sample})`,
      );
    }
  }
  return violations.sort();
}

export function auditFileHealthRatchet(overrides = new Map()) {
  const allFiles = [...listSrcCodeFiles(overrides), ...listCssFiles(overrides)].sort();
  const violations = [];
  for (const file of allFiles) {
    if (file.endsWith('.css') && !file.startsWith('src/styles/')) {
      violations.push(`Stylesheet outside src/styles/: ${file} (keep modular CSS under src/styles/ per DESIGN.md)`);
    }
    const name = basename(file);
    if (JUNK_DRAWER_FILENAMES.has(name)) {
      violations.push(`Forbidden vague module name ${file}; use a domain-specific filename`);
    }
    const lines = countLines(readFile(file, overrides));
    const limit = LEGACY_FILE_LINE_CEILING[file] ?? DEFAULT_MAX_FILE_LINES;
    if (lines > limit) {
      violations.push(
        `File line-count ratchet exceeded in ${file}: ${lines} > ceiling ${limit} (extract a focused module instead of growing this file)`,
      );
    }
  }
  return violations.sort();
}

export function auditDesignAntiPatterns(overrides = new Map()) {
  const srcFiles = listSrcCodeFiles(overrides);
  const violations = [];
  for (const file of srcFiles) {
    const content = readFile(file, overrides);
    if ((file.startsWith('src/chat/') || file.startsWith('src/bots/') || file.startsWith('src/shared/')) && FORBIDDEN_NARROW_PILL_RE.test(content)) {
      violations.push(`Forbidden narrow-sidebar fixed intent pills in ${file} (DESIGN.md section 5 item 8)`);
    }
    if (file.startsWith('src/prospecting/') && FORBIDDEN_AUTO_OUTREACH_RE.test(content)) {
      violations.push(`Forbidden fake auto-outreach action copy in ${file} (DESIGN.md section 5 item 9)`);
    }
  }
  return violations.sort();
}

function auditBrowserExpiry(overrides) {
  const files = new Set(globSync('tests/browser/*.mjs').map(file => file.replaceAll('\\', '/')));
  for (const file of overrides.keys()) {
    if (/^tests\/browser\/[^/]+\.mjs$/.test(file)) files.add(file);
  }
  const violations = [];
  for (const file of files) {
    if (/(?:\bexpiresAt\b|"expiresAt"|'expiresAt')\s*:\s*['"`]20\d{2}-\d{2}-\d{2}T/.test(readFile(file, overrides))) {
      violations.push(`Hardcoded expiresAt in ${file} (use a relative time such as new Date(Date.now() + 60000).toISOString())`);
    }
  }
  return violations.sort();
}

export function auditDesignRatchet(overrides = new Map()) {
  return [
    ...auditAgentsDocSize(overrides),
    ...auditBrowserExpiry(overrides),
    ...auditUndefinedCssVars(overrides),
    ...auditDecorativeEmojis(overrides),
    ...auditDesignAntiPatterns(overrides),
    ...auditCssHexRatchet(overrides),
    ...auditUnusedCssClasses(overrides),
    ...auditFileHealthRatchet(overrides),
  ];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const violations = auditDesignRatchet();
  if (violations.length) {
    console.error('Design & redundancy ratchet violations:');
    for (const v of violations) console.error(`  - ${v}`);
    process.exit(1);
  }
  const cssCount = listCssFiles().length;
  const srcCount = listSrcCodeFiles().length;
  console.log(
    `OK design ratchet clean (${cssCount} CSS + ${srcCount} TS/TSX files checked; AGENTS <= 4KB, defined CSS vars, 0 decorative emojis, hex/unused-CSS/file-size ceilings held)`,
  );
}
