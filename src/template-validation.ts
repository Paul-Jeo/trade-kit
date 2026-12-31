import {builtinTemplates, docTypes} from './company-templates.ts';
import {isDocType, type CustomTemplateConfig, type TemplateThemeConfig} from './domain.ts';

export const customHtmlLimit = 300 * 1024;
export const customXlsxLimit = 6 * 1024 * 1024;
export const rasterImage = /^data:image\/(?:png|jpe?g|webp|gif);base64,[a-z0-9+/]+={0,2}$/i;
export const templatePath = /^(?:[a-z_][a-z0-9_]*)(?:\.(?:[a-z_][a-z0-9_]*|\d+))*$/i;
export const templateXlsxId = /^[a-f0-9]{64}$/;

const utf8Encoder = new TextEncoder();
export const utf8ByteLength = (text: string) => utf8Encoder.encode(text).length;

function safeStyle(css: string) {
  // Escape sequences and entities can hide resource names from a textual check.
  if (/[\\<&\x00-\x08\x0b\x0c\x0e-\x1f]|\/\*|@(?:import|font-face|namespace)\b|\{\{|(?:expression|image-set)\s*\(/i.test(css)) return false;
  const urls = [...css.matchAll(/\burl\s*\(\s*(?:(["'])(.*?)\1|([^)]*?))\s*\)/gi)];
  return urls.length === [...css.matchAll(/\burl\s*\(/gi)].length &&
    urls.every(match => rasterImage.test(match[2] ?? match[3]));
}

const tags = new Set('html head title body style main header footer section article aside div p span strong b em i u small br hr h1 h2 h3 h4 h5 h6 table caption colgroup col thead tbody tfoot tr th td ul ol li dl dt dd img'.split(' '));
const attrs = new Set('id class style src alt title width height align valign rowspan colspan span scope lang dir border cellpadding cellspacing bgcolor'.split(' '));
const benignStyleTag = /<style\b((?:\s+(?:type\s*=\s*(?:"text\/css"|'text\/css'|text\/css)|media\s*=\s*(?:"(?:print|screen|all)"|'(?:print|screen|all)'|(?:print|screen|all))))*)\s*>/gi;
const benignViewportMeta = /<meta\s+(?=[^>]*\bname\s*=\s*(?:"viewport"|'viewport'|viewport(?=[\s/>])))(?:[^<>{}"']|"[^<>"{}]*"|'[^<>'{}]*')*\/?>/gi;

function safeClassAttr(value: string) {
  if (/[<>]/.test(value)) return false;
  if (!/[{}]/.test(value)) return true;
  const stripped = value.replace(/\{\{\s*(?:#(?:if|unless)\s+[a-zA-Z_][a-zA-Z0-9_.]*|\/(?:if|unless)|else|[a-zA-Z_][a-zA-Z0-9_.]*)\s*\}\}/g, ' ');
  return !/[{}<>]/.test(stripped) && /^[a-zA-Z0-9_.\-\s]*$/.test(stripped);
}

export function normalizeCustomHtml(html: string) {
  const cleaned = html.trim()
    .replace(/<!--[^]*?-->/g, '')
    .replace(benignViewportMeta, '')
    .replace(benignStyleTag, '<style>');
  return cleaned.replace(/<style\s*>([^]*?)<\/style\s*>/gi, (_full, css: string) =>
    `<style>${css.replace(/\/\*[\s\S]*?\*\//g, '')}</style>`);
}

export function sanitizeCustomHtml(html: string) {
  const invalid = () => { throw new Error('模板含有不能使用的网页内容，请换一份文件。'); };
  if (!html.trim() || utf8ByteLength(html) > customHtmlLimit || /javascript\s*:|<[\s/]*(?:script|iframe|object|embed)\b/i.test(html)) invalid();
  const source = normalizeCustomHtml(html);
  const markup = source.replace(/<style\s*>([^]*?)<\/style\s*>/gi, (_, css: string) => {
    if (!safeStyle(css)) invalid();
    return '';
  });
  const attribute = /\s+([a-z][\w-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([\w.-]+))/iy;
  const remaining = markup.replace(/<!doctype html\s*>|<meta\s+charset\s*=\s*(?:"utf-8"|'utf-8'|utf-8)\s*\/?>|<\/?([a-z][\w-]*)((?:"[^"]*"|'[^']*'|[^"'<>])*)>/gi,
    (full, name: string | undefined, tail: string | undefined) => {
      if (!name) return '';
      name = name.toLowerCase();
      if (!tags.has(name) || name === 'style') invalid();
      const closing = full.startsWith('</');
      const raw = tail!.replace(/\s*\/?\s*$/, '');
      if (closing && raw) invalid();
      let end = 0;
      while (end < raw.length) {
        attribute.lastIndex = end;
        const match = attribute.exec(raw);
        if (!match) return invalid();
        end = attribute.lastIndex;
        const key = match[1].toLowerCase(), value = match[2] ?? match[3] ?? match[4];
        if (!attrs.has(key) && !/^aria-[a-z-]+$/.test(key)) invalid();
        if (key === 'class') {
          if (!safeClassAttr(value)) invalid();
        } else if (/[<>{}]/.test(value)) {
          invalid();
        }
        if (key === 'src' && (name !== 'img' || !rasterImage.test(value))) invalid();
        if (key === 'style' && !safeStyle(value)) invalid();
      }
      return '';
    });
  if (remaining.includes('<')) invalid();
  return source;
}

export function decodeBase64Bytes(value: string, max: number): Uint8Array {
  if (!value || value.length > max || !/^[a-z0-9+/]+={0,2}$/i.test(value) || value.length % 4 !== 0)
    throw new Error('文件内容不完整。');
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  let reencoded = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    reencoded += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  if (btoa(reencoded) !== value) throw new Error('文件内容不完整。');
  return bytes;
}

function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
}
const boundedText = (value: unknown, length: number) => typeof value === 'string' && value.length <= length;

const themeDensities = ['compact', 'standard', 'comfortable'];
const themeFontSizes = ['compact', 'standard', 'large'];

export function validThemeConfig(theme: unknown): theme is TemplateThemeConfig {
  if (!record(theme, ['accent', 'density', 'fontSize', 'showLogo', 'showSeal', 'showBank', 'showDeclaration', 'highlightWarningTerms'])) {
    return false;
  }
  if (theme.accent !== undefined && (typeof theme.accent !== 'string' || !/^#[0-9a-f]{6}$/i.test(theme.accent))) return false;
  if (theme.density !== undefined && (typeof theme.density !== 'string' || !themeDensities.includes(theme.density))) return false;
  if (theme.fontSize !== undefined && (typeof theme.fontSize !== 'string' || !themeFontSizes.includes(theme.fontSize))) return false;
  for (const key of ['showLogo', 'showSeal', 'showBank', 'showDeclaration', 'highlightWarningTerms'] as const) {
    if (theme[key] !== undefined && typeof theme[key] !== 'boolean') return false;
  }
  return true;
}

export function validCustomTemplate(custom: unknown): custom is CustomTemplateConfig {
  if (!record(custom, ['engine', 'sourceKind', 'sourceFilename', 'docTypes', 'html', 'xlsxBase64', 'xlsxAssetId', 'coverImageId', 'fieldMappings', 'builtinId', 'bilingualLabels', 'showBankOnQuotation', 'staticLabels'])) return false;
  const {engine, sourceKind, sourceFilename, docTypes: types, html, xlsxBase64, xlsxAssetId, coverImageId, fieldMappings, builtinId, bilingualLabels, showBankOnQuotation, staticLabels} = custom;
  if (typeof sourceKind !== 'string') return false;
  if (sourceFilename !== undefined && !boundedText(sourceFilename, 255)) return false;
  if (coverImageId !== undefined && (typeof coverImageId !== 'string' || !templateXlsxId.test(coverImageId))) return false;
  if (bilingualLabels !== undefined && typeof bilingualLabels !== 'boolean') return false;
  if (showBankOnQuotation !== undefined && typeof showBankOnQuotation !== 'boolean') return false;
  if (staticLabels !== undefined) {
    if (!staticLabels || typeof staticLabels !== 'object' || Array.isArray(staticLabels)) return false;
    const entries = Object.entries(staticLabels as Record<string, unknown>);
    if (entries.length > 100 || entries.some(([key, value]) =>
      !/^[a-zA-Z_][a-zA-Z0-9_.-]{0,79}$/.test(key) || !boundedText(value, 500))) return false;
  }
  if (types !== undefined && (!Array.isArray(types) || !types.length || types.length > docTypes.length || new Set(types).size !== types.length ||
    !types.every(isDocType))) return false;
  if (fieldMappings !== undefined && (!Array.isArray(fieldMappings) || fieldMappings.length > 2000 || fieldMappings.some(entry =>
    !record(entry, ['originalText', 'placeholder', 'label', 'location']) || !boundedText(entry.originalText, 1000) ||
    typeof entry.placeholder !== 'string' || entry.placeholder.length > 160 || !templatePath.test(entry.placeholder) ||
    !boundedText(entry.label, 100) || (entry.location !== undefined && !boundedText(entry.location, 300))))) return false;
  const knownBuiltin = typeof builtinId === 'string' && Object.hasOwn(builtinTemplates, builtinId);
  if (engine === 'xlsx') {
    if (sourceKind !== 'imported-xlsx' || html !== undefined || builtinId !== undefined) return false;
    if (xlsxAssetId !== undefined) return xlsxBase64 === undefined && typeof xlsxAssetId === 'string' && templateXlsxId.test(xlsxAssetId);
    if (typeof xlsxBase64 !== 'string') return false;
    try {
      const bytes = decodeBase64Bytes(xlsxBase64, customXlsxLimit);
      return bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
    } catch { return false; }
  }
  if (engine !== 'html' || xlsxBase64 !== undefined || xlsxAssetId !== undefined) return false;
  if (sourceKind === 'builtin') return knownBuiltin && html === undefined;
  if (!['imported-docx', 'imported-pdf', 'imported-image'].includes(sourceKind)) return false;
  if (html === undefined) return knownBuiltin;
  if (builtinId !== undefined || typeof html !== 'string') return false;
  try { sanitizeCustomHtml(html); return true; }
  catch { return false; }
}
