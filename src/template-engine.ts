import {customTemplateFor, type BuiltinTemplateId} from './company-templates.ts';
import type {CompanyTemplate, DocType, TemplateDensity} from './domain.ts';
import {builtinHtml} from './template-builtins.ts';
import {buildCustomTemplateContext, type CustomTemplateRenderInput} from './template-context.ts';
import {rasterImage, sanitizeCustomHtml, templatePath} from './template-validation.ts';

type Context = Record<string, unknown>;
type Token = {type: 'text' | 'value' | 'image'; value: string} |
  {type: 'each' | 'if' | 'unless'; value: string; children: Token[]; alternate: Token[]};
const imageClasses: Record<string, string> = {logoImg: 'logo', sealImg: 'seal', 'item.imageTag': 'product-image'};
const own = (value: unknown, key: string): unknown =>
  value && typeof value === 'object' && Object.hasOwn(value, key) ? (value as Context)[key] : undefined;
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]!);
const pathValue = (scope: unknown, parts: string[]) => parts.reduce(own, scope);
const hasValue = (value: unknown) => Array.isArray(value) ? value.length > 0 : Boolean(value);
const itemAliases: Record<string, string> = {
  items: 'item', terms: 'term', params: 'param', extras: 'extra', feeItems: 'fee', columns: 'column', clauses: 'clause',
};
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

const densityTokens: Record<TemplateDensity, {padY: string; padX: string; gap: string; lineHeight: string}> = {
  compact: {padY: '3.5px', padX: '5.5px', gap: '9px', lineHeight: '1.28'},
  standard: {padY: '5.5px', padX: '8px', gap: '14px', lineHeight: '1.4'},
  comfortable: {padY: '8px', padX: '10px', gap: '18px', lineHeight: '1.52'},
};

export function customTemplateHtml(input: CustomTemplateRenderInput, view: DocType, template: CompanyTemplate) {
  const config = customTemplateFor(template, view);
  if (config?.engine !== 'html') throw new Error('请选择网页样式的模板。');
  const source = config.html ?? builtinHtml[config.builtinId as BuiltinTemplateId];
  const compiled = compileCustomHtml(sanitizeCustomHtml(source))(buildCustomTemplateContext(input, view, template));
  const theme = template.themeConfig;
  const margin = {compact: 7, standard: 11, wide: 15}[template.layoutOptions.margin ?? 'standard'];
  const fontTier = theme?.fontSize ?? template.layoutOptions.fontSize ?? 'standard';
  const font = {compact: 9, standard: 10, large: 11}[fontTier];
  const density = densityTokens[theme?.density ?? 'standard'];
  const direction = template.paper === 'landscape' ? 'landscape' : 'portrait';
  const rawAccent = theme?.accent ?? template.accent;
  const accent = /^#[0-9a-f]{6}$/i.test(rawAccent) ? rawAccent : '#194D85';
  const csp = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";
  const customOverrides = [
    config.html && accent.toUpperCase() !== '#194D85' ? `h1{color:${accent} !important}` : '',
    config.html && theme?.density === 'compact' ? 'td,th{padding:3px 5px !important}body{line-height:1.25 !important}' : '',
    config.html && theme?.density === 'comfortable' ? 'td,th{padding:7px 9px !important}body{line-height:1.5 !important}' : '',
  ].filter(Boolean).join('');
  return '<!doctype html><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${csp}">` +
    `<style>:root{--accent:${accent};--font-size:${font}pt;--pad-y:${density.padY};--pad-x:${density.padX};--block-gap:${density.gap};--line-height:${density.lineHeight}}` +
    `html,body{-webkit-print-color-adjust:exact;print-color-adjust:exact}` +
    `body{font-family:Arial,"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif;font-size:${font}pt}` +
    `.logo{max-width:180px;max-height:56px;object-fit:contain}.seal{max-width:180px;max-height:80px;object-fit:contain}.product-image{max-width:72px;max-height:72px;object-fit:contain}</style>` +
    compiled.replace(/^\s*<!doctype html\s*>/i, '') +
    `<style>@page{size:A4 ${direction} !important;margin:${margin}mm !important}${customOverrides}</style>`;
}
