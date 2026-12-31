import type {TradeGuideArticleMeta, TradeGuideSectionMeta} from './manifest.ts';

export type InlineNode =
  | {type: 'text'; text: string}
  | {type: 'strong'; children: InlineNode[]}
  | {type: 'em'; children: InlineNode[]}
  | {type: 'code'; text: string}
  | {type: 'link'; href: string; external: boolean; children: InlineNode[]};

export interface MarkdownTocItem {
  id: string;
  level: 2 | 3 | 4;
  number: string;
  text: string;
}

export interface MarkdownScriptBlock {
  type: 'script';
  id: string;
  label: string;
  lang: string;
  text: string;
  note: string;
}

export type MarkdownBlock =
  | {type: 'heading'; level: 1 | 2 | 3 | 4; id: string; number: string; text: string; children: InlineNode[]}
  | {type: 'paragraph'; children: InlineNode[]}
  | {type: 'list'; ordered: boolean; items: InlineNode[][]}
  | {type: 'callout'; tone: 'info' | 'warn'; title: string; paragraphs: InlineNode[][]}
  | MarkdownScriptBlock
  | {type: 'code'; lang: string; code: string}
  | {type: 'table'; headers: InlineNode[][]; rows: InlineNode[][][]}
  | {type: 'figure'; src: string; alt: string; caption: string}
  | {type: 'hr'};

export interface ParsedMarkdownDoc {
  blocks: MarkdownBlock[];
  toc: MarkdownTocItem[];
  scripts: MarkdownScriptBlock[];
  plainText: string;
}

export interface TradeGuideSearchEntry {
  section: TradeGuideSectionMeta;
  article: TradeGuideArticleMeta;
  searchableText: string;
  plainBody: string;
}

export interface TradeGuideSearchHit {
  section: TradeGuideSectionMeta;
  article: TradeGuideArticleMeta;
  snippet: string;
  score: number;
}

const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const SAME_ORIGIN_CHECK_BASE = 'https://vela.invalid';

/**
 * Strictly sanitizes link URLs against javascript:, data:, vbscript:, control-char
 * smuggling, backslash authority confusion, and protocol-relative open redirects.
 */
export function sanitizeLinkUrl(rawUrl: string): {href: string; external: boolean} | null {
  const cleaned = rawUrl.replace(/[\u0000-\u001f\u007f]+/g, '').trim();
  if (!cleaned) return null;
  if (cleaned.startsWith('#')) {
    return /^#[A-Za-z0-9_:-]+$/.test(cleaned) ? {href: cleaned, external: false} : null;
  }
  if (cleaned.startsWith('/')) {
    if (cleaned.startsWith('//') || cleaned.includes('\\')) return null;
    try {
      const resolved = new URL(cleaned, SAME_ORIGIN_CHECK_BASE);
      if (resolved.origin !== SAME_ORIGIN_CHECK_BASE) return null;
      return {href: `${resolved.pathname}${resolved.search}${resolved.hash}`, external: false};
    } catch {
      return null;
    }
  }
  if (cleaned.includes('\\')) return null;
  // Reject relative paths containing colons before the first slash that could be treated as schemes.
  const firstSlash = cleaned.indexOf('/');
  const schemePart = firstSlash >= 0 ? cleaned.slice(0, firstSlash) : cleaned;
  if (!schemePart.includes(':')) {
    return null;
  }
  try {
    const parsed = new URL(cleaned);
    if (!SAFE_LINK_PROTOCOLS.has(parsed.protocol.toLowerCase())) return null;
    return {href: parsed.href, external: parsed.protocol !== 'mailto:'};
  } catch {
    return null;
  }
}

/**
 * Strictly sanitizes image sources. Blocks javascript:, data:, vbscript:, and path traversal.
 * Allows safe relative asset paths (e.g. `./images/a.png`, `images/a.png`) or explicit https URLs.
 */
export function sanitizeImageSrc(rawSrc: string): string | null {
  const cleaned = rawSrc.replace(/[\u0000-\u001f\u007f]+/g, '').trim();
  if (!cleaned) return null;
  if (cleaned.startsWith('./') || cleaned.startsWith('/assets/')) {
    if (cleaned.includes('..') || /[\\<>'"]/.test(cleaned)) return null;
    if (!/\.(?:svg|png|jpe?g|webp|gif)$/i.test(cleaned)) return null;
    return cleaned;
  }
  if (!cleaned.startsWith('/') && !cleaned.includes(':')) {
    if (cleaned.includes('..') || /[\\<>'"]/.test(cleaned)) return null;
    if (!/\.(?:svg|png|jpe?g|webp|gif)$/i.test(cleaned)) return null;
    return `./${cleaned}`;
  }
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol.toLowerCase() !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function createAnchorId(text: string, assignedIds: Set<string>): string {
  const base = text
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, '')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'section';
  let candidate = `tg-${base}`;
  let suffix = 2;
  while (assignedIds.has(candidate)) {
    candidate = `tg-${base}-${suffix}`;
    suffix++;
  }
  assignedIds.add(candidate);
  return candidate;
}

export function inlineToPlainText(nodes: readonly InlineNode[]): string {
  let out = '';
  for (const node of nodes) {
    if (node.type === 'text' || node.type === 'code') out += node.text;
    else out += inlineToPlainText(node.children);
  }
  return out;
}

export function parseInlineMarkdown(source: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  let i = 0;

  const pushText = (value: string) => {
    if (!value) return;
    const last = nodes.at(-1);
    if (last?.type === 'text') last.text += value;
    else nodes.push({type: 'text', text: value});
  };

  while (i < source.length) {
    const ch = source[i];

    // Escaped markdown punctuation
    if (ch === '\\' && i + 1 < source.length && /[\\`*_{}[\]()#+\-.!|>]/.test(source[i + 1])) {
      pushText(source[i + 1]);
      i += 2;
      continue;
    }

    // Inline code
    if (ch === '`') {
      const end = source.indexOf('`', i + 1);
      if (end > i + 1) {
        nodes.push({type: 'code', text: source.slice(i + 1, end)});
        i = end + 1;
        continue;
      }
    }

    // Strong (**...**)
    if (ch === '*' && source[i + 1] === '*') {
      const end = source.indexOf('**', i + 2);
      if (end > i + 2) {
        nodes.push({type: 'strong', children: parseInlineMarkdown(source.slice(i + 2, end))});
        i = end + 2;
        continue;
      }
    }

    // Emphasis (*...*)
    if (ch === '*' && source[i + 1] !== '*' && source[i + 1] !== ' ') {
      const end = source.indexOf('*', i + 1);
      if (end > i + 1 && source[end - 1] !== ' ') {
        nodes.push({type: 'em', children: parseInlineMarkdown(source.slice(i + 1, end))});
        i = end + 1;
        continue;
      }
    }

    // Links ([label](url))
    if (ch === '[') {
      const closeBracket = source.indexOf(']', i + 1);
      if (closeBracket > i + 1 && source[closeBracket + 1] === '(') {
        const closeParen = source.indexOf(')', closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = source.slice(i + 1, closeBracket);
          const rawHref = source.slice(closeBracket + 2, closeParen);
          const safe = sanitizeLinkUrl(rawHref);
          const children = parseInlineMarkdown(label);
          if (safe) {
            nodes.push({type: 'link', href: safe.href, external: safe.external, children});
          } else {
            // Unsafe protocol (javascript:, data:, etc.): strip URL and keep plain label text only.
            for (const child of children) nodes.push(child);
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    pushText(ch);
    i++;
  }

  return nodes;
}

function parseFenceAttributes(meta: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s]+))/g;
  for (const match of meta.matchAll(attrRe)) {
    attrs[match[1].toLowerCase()] = (match[2] ?? match[3] ?? match[4] ?? '').trim();
  }
  return attrs;
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
      continue;
    }
    if (trimmed[i] === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += trimmed[i];
  }
  cells.push(current.trim());
  return cells;
}

function isTableDividerLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
}

function isBlockStarter(line: string, nextLine: string | undefined): boolean {
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (/^#{1,4}\s+/.test(trimmed)) return true;
  if (/^```/.test(trimmed)) return true;
  if (/^>\s?/.test(trimmed)) return true;
  if (/^(?:[-*+]\s+|\d+\.\s+)/.test(trimmed)) return true;
  if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) return true;
  if (/^!\[[^\]]*\]\([^)]+\)$/.test(trimmed)) return true;
  if (trimmed.includes('|') && nextLine !== undefined && isTableDividerLine(nextLine)) return true;
  return false;
}

const HEADING_MARKER = /^(?:[①-⑳]|[（(]\d+[）)]|[一二三四五六七八九十百]+、|\d+、|\d+(?:\.\d+)*\.\s+|\d+(?:\.\d+)+\s+)\s*/;

export function parseTradeGuideMarkdown(rawMarkdown: string): ParsedMarkdownDoc {
  const normalized = String(rawMarkdown ?? '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const blocks: MarkdownBlock[] = [];
  const toc: MarkdownTocItem[] = [];
  const scripts: MarkdownScriptBlock[] = [];
  const plainParts: string[] = [];
  const assignedAnchors = new Set<string>();
  const counters = [0, 0, 0];

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({type: 'hr'});
      i++;
      continue;
    }

    // Fenced blocks (```script ... or standard ```lang)
    const fenceMatch = trimmed.match(/^```([^\s]*)(.*)$/);
    if (fenceMatch) {
      const lang = fenceMatch[1].toLowerCase();
      const rest = fenceMatch[2].trim();
      const contentLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        contentLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const body = contentLines.join('\n').trim();
      if (lang === 'script') {
        if (!body) continue;
        const attrs = parseFenceAttributes(rest);
        const scriptBlock: MarkdownScriptBlock = {
          type: 'script',
          id: `script-${scripts.length + 1}`,
          label: attrs.label || `实战话术 ${scripts.length + 1}`,
          lang: attrs.lang || '话术模板',
          text: body,
          note: attrs.note || '',
        };
        blocks.push(scriptBlock);
        scripts.push(scriptBlock);
        plainParts.push(scriptBlock.label, scriptBlock.lang, scriptBlock.text, scriptBlock.note);
      } else {
        blocks.push({type: 'code', lang, code: body});
        plainParts.push(body);
      }
      continue;
    }

    // Headings (# .. ####)
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      const level = headingMatch[1].length as 1 | 2 | 3 | 4;
      const children = parseInlineMarkdown(headingMatch[2]);
      const id = createAnchorId(inlineToPlainText(children).trim(), assignedAnchors);
      let number = '';
      if (level !== 1) {
        const depth = level - 2;
        for (let parent = 0; parent < depth; parent++) counters[parent] ||= 1;
        counters[depth]++;
        counters.fill(0, depth + 1);
        number = counters.slice(0, depth + 1).join('.');
        const first = children[0];
        if (first?.type === 'text') first.text = first.text.replace(HEADING_MARKER, '');
      }
      const text = inlineToPlainText(children).trim();
      blocks.push({type: 'heading', level, id, number, text, children});
      if (level !== 1) toc.push({id, level, number, text});
      plainParts.push(text);
      i++;
      continue;
    }

    // Standalone image figure: ![alt](src)
    const figureMatch = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (figureMatch) {
      const alt = figureMatch[1].trim();
      const safeSrc = sanitizeImageSrc(figureMatch[2]);
      if (safeSrc) {
        blocks.push({type: 'figure', src: safeSrc, alt: alt || '配图', caption: alt});
        if (alt) plainParts.push(alt);
      } else if (alt) {
        const children = parseInlineMarkdown(alt);
        blocks.push({type: 'paragraph', children});
        plainParts.push(inlineToPlainText(children));
      }
      i++;
      continue;
    }

    // Callout / blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      let tone: 'info' | 'warn' = 'info';
      let title = '实操提示';
      let bodyLines = quoteLines;
      const markerMatch = quoteLines[0]?.match(/^\[!(NOTE|TIP|INFO|WARNING|CAUTION|IMPORTANT)\]\s*(.*)$/i);
      if (markerMatch) {
        const kind = markerMatch[1].toUpperCase();
        tone = kind === 'WARNING' || kind === 'CAUTION' ? 'warn' : 'info';
        title = markerMatch[2].trim() || (tone === 'warn' ? '注意事项' : '实操提示');
        bodyLines = quoteLines.slice(1);
      }
      const paragraphs: InlineNode[][] = [];
      let paraBuf: string[] = [];
      for (const qLine of bodyLines) {
        if (!qLine.trim()) {
          if (paraBuf.length) {
            paragraphs.push(parseInlineMarkdown(paraBuf.join(' ')));
            paraBuf = [];
          }
        } else {
          paraBuf.push(qLine.trim());
        }
      }
      if (paraBuf.length) paragraphs.push(parseInlineMarkdown(paraBuf.join(' ')));
      if (paragraphs.length === 0) paragraphs.push(parseInlineMarkdown(title));
      blocks.push({type: 'callout', tone, title, paragraphs});
      plainParts.push(title, ...paragraphs.map(inlineToPlainText));
      continue;
    }

    // GFM pipe table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableDividerLine(lines[i + 1])) {
      const headerCells = splitTableRow(trimmed).map(parseInlineMarkdown);
      i += 2;
      const rows: InlineNode[][][] = [];
      while (i < lines.length) {
        const rowLine = lines[i].trim();
        if (!rowLine || !rowLine.includes('|')) break;
        const cells = splitTableRow(rowLine).map(parseInlineMarkdown);
        while (cells.length < headerCells.length) cells.push([]);
        rows.push(cells.slice(0, headerCells.length));
        i++;
      }
      blocks.push({type: 'table', headers: headerCells, rows});
      plainParts.push(
        ...headerCells.map(inlineToPlainText),
        ...rows.flat().map(inlineToPlainText),
      );
      continue;
    }

    // Unordered / ordered list
    const ulMatch = trimmed.match(/^[-*+]\s+(.+)$/);
    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch);
      const itemRe = ordered ? /^\d+\.\s+(.+)$/ : /^[-*+]\s+(.+)$/;
      const items: InlineNode[][] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const match = cur.match(itemRe);
        if (!match) break;
        items.push(parseInlineMarkdown(match[1]));
        i++;
      }
      blocks.push({type: 'list', ordered, items});
      plainParts.push(...items.map(inlineToPlainText));
      continue;
    }

    // Paragraph (joins consecutive plain lines)
    const paraLines: string[] = [trimmed];
    i++;
    while (i < lines.length && !isBlockStarter(lines[i], lines[i + 1])) {
      paraLines.push(lines[i].trim());
      i++;
    }
    const children = parseInlineMarkdown(paraLines.join(' '));
    blocks.push({type: 'paragraph', children});
    plainParts.push(inlineToPlainText(children));
  }

  return {
    blocks,
    toc,
    scripts,
    plainText: plainParts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim(),
  };
}

export function extractScriptBlocks(doc: ParsedMarkdownDoc): MarkdownScriptBlock[] {
  return doc.scripts;
}

export function buildTradeGuideSearchIndex(
  sections: readonly TradeGuideSectionMeta[],
  articles: readonly TradeGuideArticleMeta[],
  getRawMarkdown: (contentFile: string) => string,
): TradeGuideSearchEntry[] {
  const sectionMap = new Map(sections.map(s => [s.id, s]));
  const entries: TradeGuideSearchEntry[] = [];
  for (const article of articles) {
    const section = sectionMap.get(article.section);
    if (!section) continue;
    const parsed = parseTradeGuideMarkdown(getRawMarkdown(article.contentFile));
    const searchableText = [
      article.title,
      article.summary,
      section.label,
      article.tags.join(' '),
      parsed.plainText,
    ]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    entries.push({
      section,
      article,
      searchableText,
      plainBody: parsed.plainText,
    });
  }
  return entries;
}

export function searchTradeGuide(
  index: readonly TradeGuideSearchEntry[],
  rawQuery: string,
): TradeGuideSearchHit[] {
  const query = rawQuery.trim();
  if (!query) return [];
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];

  const hits: TradeGuideSearchHit[] = [];
  for (const entry of index) {
    const lowerAll = entry.searchableText.toLowerCase();
    if (!tokens.every(token => lowerAll.includes(token))) continue;

    const lowerTitle = entry.article.title.toLowerCase();
    let score = 1;
    for (const token of tokens) {
      if (lowerTitle.includes(token)) score += 10;
      if (entry.article.tags.some(tag => tag.toLowerCase().includes(token))) score += 4;
    }

    const bodyLower = entry.plainBody.toLowerCase();
    let firstIdx = -1;
    let firstLen = tokens[0].length;
    for (const token of tokens) {
      const pos = bodyLower.indexOf(token);
      if (pos !== -1 && (firstIdx === -1 || pos < firstIdx)) {
        firstIdx = pos;
        firstLen = token.length;
      }
    }

    let snippet: string;
    if (firstIdx >= 0) {
      const start = Math.max(0, firstIdx - 22);
      const end = Math.min(entry.plainBody.length, firstIdx + firstLen + 42);
      snippet = `${start > 0 ? '…' : ''}${entry.plainBody.slice(start, end)}${end < entry.plainBody.length ? '…' : ''}`;
    } else {
      snippet = entry.article.summary;
    }

    hits.push({
      section: entry.section,
      article: entry.article,
      snippet,
      score,
    });
  }

  return hits.sort((a, b) => b.score - a.score || a.article.order - b.article.order);
}

/**
 * Splits text into plain/highlighted segments for safe React rendering without innerHTML.
 */
export function splitHighlightSegments(
  text: string,
  rawQuery: string,
): Array<{text: string; matched: boolean}> {
  const query = rawQuery.trim();
  if (!query || !text) return [{text, matched: false}];
  const tokens = [...new Set(query.split(/\s+/).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .map(token => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!tokens.length) return [{text, matched: false}];

  const re = new RegExp(`(${tokens.join('|')})`, 'gi');
  const parts = text.split(re).filter(part => part.length > 0);
  const lowerSet = new Set(query.toLowerCase().split(/\s+/).filter(Boolean));
  return parts.map(part => ({
    text: part,
    matched: lowerSet.has(part.toLowerCase()),
  }));
}
