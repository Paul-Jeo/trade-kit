import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {constants, existsSync, readdirSync, statSync} from 'node:fs';
import {access, copyFile, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {homedir, tmpdir} from 'node:os';
import {basename, delimiter, dirname, extname, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import type {CompanyTemplate, DocType} from '../../src/domain.ts';
import {customTemplateFor, factoryTemplates} from '../../src/company-templates.ts';
import {builtinHtml} from './builtins.ts';
import {buildCustomTemplateContext} from './context.ts';
import {customXlsxLimit, decodeTemplateBase64, rasterImage, sanitizeCustomHtml, templatePath} from './validation.ts';

type Context = Record<string, unknown>;
type Token = {type: 'text' | 'value' | 'image'; value: string} |
  {type: 'each' | 'if' | 'unless'; value: string; children: Token[]; alternate: Token[]};
const imageClasses: Record<string, string> = {logoImg: 'logo', sealImg: 'seal', 'item.imageTag': 'product-image'};
const own = (value: unknown, key: string): unknown =>
  value && typeof value === 'object' && Object.hasOwn(value, key) ? (value as Context)[key] : undefined;
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]!);
const pathValue = (scope: unknown, parts: string[]) => parts.reduce(own, scope);
const hasValue = (value: unknown) => Array.isArray(value) ? value.length > 0 : Boolean(value);
const itemAliases: Record<string, string> = {items: 'item', terms: 'term', params: 'param', extras: 'extra', feeItems: 'fee', columns: 'column'};
const syntaxError = () => new Error('模板里的替换标记不完整，请重新导入。');

export function compileCustomHtml(source: string) {
  const root: Token[] = [];
  let tokens = root;
  const stack: {parent: Token[]; block: Extract<Token, {children: Token[]}>; inElse: boolean}[] = [];
  const addText = (value: string) => {
    if (value.includes('{{')) throw syntaxError();
    if (value) tokens.push({type: 'text', value});
  };
  let offset = 0;
  for (const match of source.matchAll(/\{\{\{([^{}]+)\}\}\}|\{\{([^{}]+)\}\}/g)) {
    addText(source.slice(offset, match.index));
    offset = match.index + match[0].length;
    const key = (match[1] ?? match[2]).trim();
    if (match[1] !== undefined) {
      if (!Object.hasOwn(imageClasses, key)) throw syntaxError();
      tokens.push({type: 'image', value: key});
    } else if (key === 'else') {
      const frame = stack.at(-1);
      if (!frame || frame.inElse || frame.block.type === 'each') throw syntaxError();
      frame.inElse = true;
      tokens = frame.block.alternate;
    } else if (key.startsWith('/')) {
      const frame = stack.pop();
      if (!frame || frame.block.type !== key.slice(1)) throw syntaxError();
      tokens = frame.parent;
    } else if (key.startsWith('#')) {
      const [kind, value, extra] = key.slice(1).split(/\s+/);
      if (extra || !templatePath.test(value ?? '') || stack.length >= 32 ||
        (kind !== 'each' && kind !== 'if' && kind !== 'unless')) throw syntaxError();
      const block: Extract<Token, {children: Token[]}> = {type: kind, value, children: [], alternate: []};
      tokens.push(block);
      stack.push({parent: tokens, block, inElse: false});
      tokens = block.children;
    } else {
      if (!templatePath.test(key)) throw syntaxError();
      tokens.push({type: 'value', value: key});
    }
  }
  addText(source.slice(offset));
  if (stack.length) throw syntaxError();

  return (context: Context) => {
    const output: string[] = [];
    let length = 0;
    let steps = 0;
    const append = (value: string) => {
      length += value.length;
      if (length > 64 * 1024 * 1024 || output.length > 1_000_000) throw new Error('单据内容太多，请拆分后重试。');
      if (value) output.push(value);
    };
    const walk = (list: Token[], scopes: Context[]) => {
      for (const token of list) {
        if (++steps > 2_000_000) throw new Error('单据内容太多，请拆分后重试。');
        if (token.type === 'text') { append(token.value); continue; }
        const parts = token.value.split('.');
        const scope = scopes.find(entry => Object.hasOwn(entry, parts[0]));
        const value = pathValue(scope, parts);
        if (token.type === 'value') {
          append(typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? escapeHtml(String(value)) : '');
        } else if (token.type === 'image') {
          for (const image of Array.isArray(value) ? value : [value]) {
            if (typeof image === 'string' && rasterImage.test(image))
              append(`<img class="${imageClasses[token.value]}" src="${image}" alt="">`);
          }
        } else if (token.type === 'each') {
          if (!Array.isArray(value)) continue;
          const name = parts.at(-1)!;
          const alias = Object.hasOwn(itemAliases, name) ? itemAliases[name] : 'item';
          for (const item of value)
            walk(token.children, [{...(item && typeof item === 'object' ? item : {}), [alias]: item, this: item}, ...scopes]);
        } else if ('children' in token) {
          const matches = token.type === 'if' ? hasValue(value) : !hasValue(value);
          walk(matches ? token.children : token.alternate, scopes);
        }
      }
    };
    walk(root, [context]);
    return output.join('');
  };
}

const windows = process.platform === 'win32';
const searchPath = (name: string) => (process.env.PATH ?? '').split(delimiter)
  .filter(Boolean).map(dir => join(dir.replace(/^"|"$/g, ''), name));

function discoverPython() {
  const configured = process.env.VELA_BUNDLED_PYTHON || process.env.QUOTE_PYTHON;
  if (configured) return configured;
  if (!windows) {
    const mac = ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3'];
    return (process.platform === 'darwin' && mac.find(path => existsSync(path))) || 'python3';
  }
  const usable = (path: string) => {
    if (/[\\/]Microsoft[\\/]WindowsApps[\\/]/i.test(path)) return false;
    const file = statSync(path, {throwIfNoEntry: false});
    return file?.isFile() && file.size > 0;
  };
  const system = [...searchPath('python.exe'), 'C:\\APP\\Anaconda\\python.exe'].find(usable);
  if (system) return system;
  const root = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs', 'Python');
  const installs = existsSync(root) ? readdirSync(root).filter(dir => /^Python\d+/i.test(dir)) : [];
  return installs.sort((a,b) => b.localeCompare(a, 'en', {numeric:true}))
    .map(dir => join(root, dir, 'python.exe')).find(usable) || 'python3.exe';
}
export const templatePython = discoverPython();
const programFiles = windows ? [process.env.PROGRAMFILES || 'C:\\Program Files',
  process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)'] : [];
const chromePaths = [
  ...[...programFiles, ...(windows && process.env.LOCALAPPDATA ? [process.env.LOCALAPPDATA] : [])]
    .flatMap(root => [join(root, 'Google/Chrome/Application/chrome.exe'), join(root, 'Microsoft/Edge/Application/msedge.exe')]),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  'google-chrome', 'chromium', 'chromium-browser', 'chrome', 'msedge',
];
async function findProgram(configured: string | undefined, options: string[]) {
  for (const option of configured ? [configured] : options) {
    const names = windows && !/\.exe$/i.test(option) ? [option + '.exe', option] : [option];
    for (const name of names) {
      const candidates = /[/\\]/.test(name) ? [resolve(name)] : searchPath(name);
      for (const candidate of candidates)
        if (await access(candidate, windows ? constants.F_OK : constants.X_OK).then(() => true, () => false)) return candidate;
    }
  }
  throw new Error('这台电脑还不能生成这种模板的预览。');
}

export function runTemplateProgram(program: string, args: string[], signal: AbortSignal, input?: unknown, timeout = 45_000) {
  signal.throwIfAborted();
  return new Promise<string>((ok, fail) => {
    const group = process.platform !== 'win32';
    const python = program === templatePython;
    const child = spawn(program, python ? ['-X', 'utf8', ...args] : args, {
      stdio: ['pipe', 'pipe', 'pipe'], detached: group, windowsHide: true,
      env: python ? {...process.env, PYTHONUTF8: '1'} : process.env,
    });
    let output = '', errors = '', failure: unknown;
    const stop = (reason: unknown) => {
      failure ??= reason;
      if (group && child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); }
        catch { child.kill('SIGKILL'); }
      } else child.kill('SIGKILL');
    };
    const abort = () => stop(signal.reason);
    signal.addEventListener('abort', abort, {once: true});
    if (signal.aborted) abort();
    const timer = setTimeout(() => stop(new Error('生成时间过长，请用较小的文件重试。')), timeout);
    child.stdout.setEncoding('utf8').on('data', chunk => {
      output += chunk;
      if (output.length > 8 * 1024 * 1024) stop(new Error('文件内容太多。'));
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { errors = (errors + chunk).slice(-8000); });
    child.on('error', error => { failure ??= error; });
    child.on('close', (code, termination) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (failure) fail(failure);
      else if (code === 0) ok(output);
      else fail(new Error(errors.trim() || `${program} exited with ${termination ?? code}`));
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input === undefined ? undefined : JSON.stringify(input));
  });
}

const pythonScript = (name: string) => resolve('server/pdf', name);
async function windowsShortStage() {
  const candidates = [
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Temp') : '',
    tmpdir(),
    join(process.env.PUBLIC || 'C:\\Users\\Public', 'Temp'),
    join(process.env.WINDIR || 'C:\\Windows', 'Temp'),
  ];
  for (const root of candidates) {
    if (!root || root.length >= 64 || /[^\x00-\x7f]/.test(root)) continue;
    try {
      await mkdir(root, {recursive: true});
      return await mkdtemp(join(root, 'vo-'));
    } catch {}
  }
  return mkdtemp(join(tmpdir(), 'vo-'));
}

export async function officePdf(source: string, dir: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const office = await findProgram(process.env.QUOTE_SOFFICE, [
    ...programFiles.map(root => join(root, 'LibreOffice/program/soffice.exe')), join(homedir(), '.local/bin/soffice'),
    '/Applications/LibreOffice.app/Contents/MacOS/soffice', 'soffice']);
  const out = join(dir, basename(source, extname(source)) + '.pdf');
  if (!windows) {
    const profile = join(dir, 'office-profile');
    const output = await runTemplateProgram(office, ['-env:UserInstallation=' + pathToFileURL(profile).href,
      '--headless', '--convert-to', 'pdf', '--outdir', dir, source], signal, undefined, 60_000);
    await access(out, constants.R_OK).catch(() => { throw new Error('表格转换 PDF 失败，请检查 LibreOffice 是否可用。'); });
    return output;
  }
  const stage = await windowsShortStage();
  try {
    const ext = extname(source) || '.xlsx';
    const stagedSource = join(stage, 'in' + ext);
    const stagedPdf = join(stage, 'in.pdf');
    await copyFile(source, stagedSource);
    const output = await runTemplateProgram(office, ['-env:UserInstallation=' + pathToFileURL(join(stage, 'p')).href,
      '--headless', '--convert-to', 'pdf', '--outdir', stage, stagedSource], signal, undefined, 60_000);
    await access(stagedPdf, constants.R_OK).catch(() => { throw new Error('表格转换 PDF 失败，请检查 LibreOffice 是否可用。'); });
    await copyFile(stagedPdf, out);
    return output;
  } finally {
    await rm(stage, {recursive: true, force: true});
  }
}

export function customTemplateHtml(input: Parameters<typeof buildCustomTemplateContext>[0], view: DocType, template: CompanyTemplate) {
  const config = customTemplateFor(template, view);
  if (config?.engine !== 'html') throw new Error('请选择网页样式的模板。');
  const source = config.html ?? builtinHtml[config.builtinId as keyof typeof factoryTemplates];
  const compiled = compileCustomHtml(sanitizeCustomHtml(source))(buildCustomTemplateContext(input, view, template));
  const margin = {compact: 7, standard: 11, wide: 15}[template.layoutOptions.margin ?? 'standard'];
  const font = {compact: 9, standard: 10, large: 11}[template.layoutOptions.fontSize ?? 'standard'];
  const direction = template.paper === 'landscape' ? 'landscape' : 'portrait';
  const accent = /^#[0-9a-f]{6}$/i.test(template.accent) ? template.accent : '#194D85';
  const csp = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";
  return '<!doctype html><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${csp}">` +
    `<style>:root{--accent:${accent}}html,body{-webkit-print-color-adjust:exact;print-color-adjust:exact}body{font-family:Arial,"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif;font-size:${font}pt}.logo{max-width:180px;max-height:56px;object-fit:contain}.seal{max-width:180px;max-height:80px;object-fit:contain}.product-image{max-width:72px;max-height:72px;object-fit:contain}</style>` +
    compiled.replace(/^\s*<!doctype html\s*>/i, '') +
    `<style>@page{size:A4 ${direction} !important;margin:${margin}mm !important}` +
    (config.html && accent.toUpperCase() !== '#194D85' ? `h1{color:${accent} !important}` : '') + '</style>';
}

async function printHtml(html: string, target: string, working: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const chrome = await findProgram(process.env.QUOTE_CHROME, chromePaths);
  const file = join(working, 'template.html');
  await writeFile(file, html);
  await runTemplateProgram(chrome, [
    '--headless=new', '--disable-gpu', '--disable-dev-shm-usage', '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--no-first-run', '--no-default-browser-check', '--no-pdf-header-footer', '--print-to-pdf-no-header',
    '--virtual-time-budget=2000', '--block-new-web-contents', '--host-resolver-rules=MAP * ~NOTFOUND',
    ...(process.env.QUOTE_CHROME_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
    `--user-data-dir=${join(working, 'chrome-profile')}`, `--print-to-pdf=${target}`, pathToFileURL(file).href,
  ], signal, undefined, 60_000);
}

export type CustomRenderResult = {pages: {file: string; width: number; height: number}[]; pageCount: number;
  warnings: string[]; sha256: string; language: string; rendererVersion: string; revision: number; templateVersion: number};

export async function renderCustomTemplate(input: Parameters<typeof buildCustomTemplateContext>[0], view: DocType,
  template: CompanyTemplate, target: string, signal: AbortSignal, scale = '3', xlsx?: Buffer): Promise<CustomRenderResult> {
  signal.throwIfAborted();
  const config = customTemplateFor(template, view);
  if (!config) throw new Error('这份单据不能使用所选模板。');
  target = resolve(target);
  await mkdir(dirname(target), {recursive: true});
  const working = await mkdtemp(join(dirname(target), 'custom-'));
  try {
    if (config.engine === 'html') {
      await printHtml(customTemplateHtml(input, view, template), target, working, signal);
    } else {
      const source = join(working, 'blank.xlsx');
      const filled = join(working, 'filled.xlsx');
      await writeFile(source, xlsx ?? decodeTemplateBase64(config.xlsxBase64!, customXlsxLimit));
      await runTemplateProgram(templatePython, [pythonScript('xlsx_template.py'), source, filled], signal,
        {context: buildCustomTemplateContext(input, view, template), orientation: template.paper, accent: template.accent});
      await officePdf(filled, working, signal);
      await copyFile(join(working, 'filled.pdf'), target);
    }
    const output = await runTemplateProgram(templatePython, [pythonScript('pdf_to_png.py'), target, scale], signal, undefined, 60_000);
    return {...JSON.parse(output), warnings: [],
      sha256: createHash('sha256').update(await readFile(target)).digest('hex'),
      language: ('_language' in input && input._language) || 'zh',
      rendererVersion: 'trade-kit-custom-1', revision: input.revision, templateVersion: input.template.version};
  } finally {
    await rm(working, {recursive: true, force: true});
  }
}
