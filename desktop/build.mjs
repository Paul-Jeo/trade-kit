import {existsSync, globSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, relative, resolve} from 'node:path';
import {build, minify, transformWithOxc} from 'vite';
import react from '@vitejs/plugin-react';
import {generateIcons} from './icons.mjs';
import {copyTree, removeTree} from './stage-runtime.mjs';

const desktopMinify = {
  module: true,
  compress: false,
  mangle: {toplevel: false, keepNames: true},
  codegen: {removeWhitespace: true, asciiOnly: false, legalComments: 'inline'},
  sourcemap: false,
};

const desktop = import.meta.dirname;
const root = dirname(desktop);
const out = join(desktop, 'dist-app');
const read = file => readFileSync(join(root, file), 'utf8');

function copy(file, filter) {
  copyTree(join(root, file), join(out, file), filter);
}

function copyDependencies() {
  const {packages} = JSON.parse(read('package-lock.json'));
  for (const [dir, pkg] of Object.entries(packages)) {
    if (!dir || pkg.dev || !dir.startsWith('node_modules/') || dir.includes('/node_modules/') ||
      dir.startsWith('node_modules/@phosphor-icons/') || /^node_modules\/(react(-.*)?|scheduler)$/.test(dir)) continue;
    if (pkg.optional && !existsSync(join(root, dir))) continue;
    copy(dir, path => !/^(?:tests?|fixtures|benchmark|docs|\.github)(?:[\\/]|$)|\.(?:ttf|otf|woff2?|ttc)$/i
      .test(relative(join(root, dir), path)));
  }
}

// Keep module locations stable for import.meta.url resources (schemas, migrations and Python).
async function compile() {
  const queue = new Set(['desktop/main.mjs', 'desktop/service-signals.mjs', 'server/api.ts', 'server/worker.ts',
    'server/translation-worker.ts', 'desktop/vela-core-stdio.mjs']);
  for (const file of queue) {
    const raw = read(file);
    const js = file.endsWith('.ts') ? (await transformWithOxc(raw, file, {target: 'es2023'})).code : raw;
    const code = js.replace(/(\b(?:from\s*|import\s*(?:\(\s*)?)['"])(\.[^'"]+\.(?:ts|mjs))(['"])/g,
      (_, prefix, spec, suffix) => {
        const dep = relative(root, resolve(root, dirname(file), spec)).replaceAll('\\', '/');
        if (!/^(src|server|desktop)\//.test(dep)) throw new Error('桌面模块越界 ' + dep);
        queue.add(dep);
        return prefix + spec.replace(/\.ts$/, '.mjs') + suffix;
      });
    const outputFile = file.replace(/\.ts$/, '.mjs');
    const minified = await minify(outputFile, code, desktopMinify);
    if (minified.errors.length) {
      throw new Error(outputFile + '\n' + minified.errors.map(e => e.codeframe || e.message).join('\n'));
    }
    const dest = join(out, outputFile);
    mkdirSync(dirname(dest), {recursive: true});
    writeFileSync(dest, minified.code);
  }
  // renderSources hashes the original source bytes, independently of executable modules.
  const inputs = read('server/render-service.ts').match(/export const renderSources\s*=\s*\[([\s\S]*?)\]/)?.[1];
  if (!inputs) throw new Error('无法读取 PDF 渲染依赖');
  for (const [, file] of inputs.matchAll(/["']((?:server|src)\/[^"']+)["']/g)) copy(file);
  return queue.size;
}

export async function buildDesktop() {
  removeTree(out);
  await generateIcons(join(out, 'desktop/assets'), {faviconPath: null});
  await build({root, configFile: false, plugins: [react()], logLevel: 'warn', envDir: false,
    build: {outDir: join(out, 'dist'), emptyOutDir: true}});
  const count = await compile();
  const {name, productName, version, description} = JSON.parse(read('desktop/package.json'));
  writeFileSync(join(out, 'package.json'), JSON.stringify({name, productName, version, description,
    type: 'module', main: 'desktop/main.mjs'}, null, 2));
  for (const file of globSync(['desktop/preload.cjs', 'desktop/*-schema.json',
    'server/migrations.sql', 'server/pdf/*.{py,json,png,txt}', 'server/crm/extraction/*.py',
    'server/kb/skill/*.{json,md}', 'desktop/builtin-skills/**/*.md'], {cwd: root})) copy(file);
  copyDependencies();
  console.log('Vela · ' + count + ' modules → ' + out);
}

if (import.meta.main) await buildDesktop();
