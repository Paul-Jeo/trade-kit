import {useState, type ReactNode} from 'react';
import {Check, Copy} from '@phosphor-icons/react';

type MarkdownBlock =
  | {type: 'heading'; level: 1 | 2 | 3 | 4; text: string}
  | {type: 'code'; lang: string; code: string}
  | {type: 'blockquote'; lines: string[]}
  | {type: 'list'; ordered: boolean; start: number; items: string[]}
  | {type: 'table'; headers: string[]; rows: string[][]}
  | {type: 'hr'}
  | {type: 'paragraph'; text: string};

function isSafeHttpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function splitTableCells(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map(cell => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || !trimmed.includes('-')) return false;
  const cells = splitTableCells(trimmed);
  return cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
}

export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    const fenceMatch = trimmed.match(/^```([\w.+#-]*)\s*$/);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({type: 'code', lang, code: codeLines.join('\n')});
      continue;
    }

    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      blocks.push({type: 'hr'});
      i++;
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length as 1 | 2 | 3 | 4,
        text: headingMatch[2],
      });
      i++;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({type: 'blockquote', lines: quoteLines});
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableCells(trimmed);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = lines[i].trim();
        if (!rowLine || !rowLine.includes('|')) break;
        rows.push(splitTableCells(rowLine));
        i++;
      }
      blocks.push({type: 'table', headers, rows});
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const cur = lines[i];
        const m = cur.match(/^\s*[-*+]\s+(.*)$/);
        if (m) {
          items.push(m[1]);
          i++;
        } else if (items.length > 0 && /^\s{2,}\S/.test(cur) && !/^\s*\d+\.\s+/.test(cur)) {
          items[items.length - 1] += '\n' + cur.trim();
          i++;
        } else {
          break;
        }
      }
      blocks.push({type: 'list', ordered: false, start: 1, items});
      continue;
    }

    const olFirst = line.match(/^\s*(\d+)\.\s+(.*)$/);
    if (olFirst) {
      const start = Math.max(1, Number(olFirst[1]) || 1);
      const items: string[] = [olFirst[2]];
      i++;
      while (i < lines.length) {
        const cur = lines[i];
        const m = cur.match(/^\s*\d+\.\s+(.*)$/);
        if (m) {
          items.push(m[1]);
          i++;
        } else if (/^\s{2,}\S/.test(cur) && !/^\s*[-*+]\s+/.test(cur)) {
          items[items.length - 1] += '\n' + cur.trim();
          i++;
        } else {
          break;
        }
      }
      blocks.push({type: 'list', ordered: true, start, items});
      continue;
    }

    const paraLines: string[] = [line];
    i++;
    while (i < lines.length) {
      const next = lines[i];
      const nextTrim = next.trim();
      if (
        !nextTrim ||
        nextTrim.startsWith('```') ||
        /^(?:---+|\*\*\*+|___+)$/.test(nextTrim) ||
        /^#{1,4}\s+/.test(nextTrim) ||
        nextTrim.startsWith('>') ||
        /^\s*[-*+]\s+/.test(next) ||
        /^\s*\d+\.\s+/.test(next) ||
        (nextTrim.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(next);
      i++;
    }
    blocks.push({type: 'paragraph', text: paraLines.join('\n')});
  }

  return blocks;
}

const INLINE_TOKEN_RE =
  /(`[^`\n]+`|\*\*[^*\n]+?\*\*|__[^_\n]+?__|~~[^~\n]+?~~|\[([^\]\n]+)\]\(([^)\n]+)\)|\*[^*\n]+?\*|https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

function renderInlineLine(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let seq = 0;
  for (const match of text.matchAll(INLINE_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      nodes.push(text.slice(lastIndex, idx));
    }
    const token = match[0];
    const key = `${keyPrefix}-${seq++}`;
    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      nodes.push(
        <code key={key} className="bots-md-inline-code">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (
      (token.startsWith('**') && token.endsWith('**')) ||
      (token.startsWith('__') && token.endsWith('__'))
    ) {
      nodes.push(<strong key={key}>{renderInlineLine(token.slice(2, -2), key)}</strong>);
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      nodes.push(<del key={key}>{renderInlineLine(token.slice(2, -2), key)}</del>);
    } else if (token.startsWith('*') && token.endsWith('*') && token.length >= 2) {
      nodes.push(<em key={key}>{renderInlineLine(token.slice(1, -1), key)}</em>);
    } else if (token.startsWith('[')) {
      const label = match[2] ?? '';
      const safeHref = isSafeHttpUrl(match[3] ?? '');
      if (safeHref) {
        nodes.push(
          <a
            key={key}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="bots-md-link"
          >
            {label}
          </a>,
        );
      } else {
        nodes.push(label || token);
      }
    } else if (/^https?:\/\//i.test(token)) {
      const safeHref = isSafeHttpUrl(token);
      if (safeHref) {
        nodes.push(
          <a
            key={key}
            href={safeHref}
            target="_blank"
            rel="noopener noreferrer"
            className="bots-md-link"
          >
            {token}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    } else {
      nodes.push(token);
    }
    lastIndex = idx + token.length;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function renderInlineMultiline(text: string, keyPrefix: string): ReactNode[] {
  const lines = text.split('\n');
  const out: ReactNode[] = [];
  lines.forEach((line, idx) => {
    if (idx > 0) out.push(<br key={`${keyPrefix}-br-${idx}`}/>);
    out.push(...renderInlineLine(line, `${keyPrefix}-l${idx}`));
  });
  return out;
}

function CodeBlockCard({lang, code}: {lang: string; code: string}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(code).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      }).catch(() => {});
    }
  };

  return (
    <div className="bots-md-code-block">
      <div className="bots-md-code-head">
        <span className="bots-md-code-lang">{lang || 'text'}</span>
        <button
          type="button"
          className="bots-md-code-copy"
          onClick={handleCopy}
          aria-label="复制代码"
        >
          {copied ? <Check size={12} aria-hidden="true"/> : <Copy size={12} aria-hidden="true"/>}
          <span>{copied ? '已复制' : '复制'}</span>
        </button>
      </div>
      <pre className="bots-md-pre">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function BotMarkdown({
  content,
  renderCodeBlock,
}: {
  content: string;
  renderCodeBlock?: (block: {lang: string; code: string; index: number}) => ReactNode | null | undefined;
}) {
  const blocks = parseMarkdownBlocks(content);
  if (blocks.length === 0) return null;

  return (
    <div className="bots-md">
      {blocks.map((block, idx) => {
        const key = `b-${idx}`;
        switch (block.type) {
          case 'heading': {
            const inner = renderInlineLine(block.text, key);
            if (block.level === 1) return <h1 key={key} className="bots-md-h1">{inner}</h1>;
            if (block.level === 2) return <h2 key={key} className="bots-md-h2">{inner}</h2>;
            if (block.level === 3) return <h3 key={key} className="bots-md-h3">{inner}</h3>;
            return <h4 key={key} className="bots-md-h4">{inner}</h4>;
          }
          case 'code': {
            const custom = renderCodeBlock?.({lang: block.lang, code: block.code, index: idx});
            if (custom !== undefined && custom !== null) {
              return <div key={key}>{custom}</div>;
            }
            return <CodeBlockCard key={key} lang={block.lang} code={block.code}/>;
          }
          case 'hr':
            return <hr key={key} className="bots-md-hr"/>;
          case 'blockquote':
            return (
              <blockquote key={key} className="bots-md-quote">
                {renderInlineMultiline(block.lines.join('\n'), key)}
              </blockquote>
            );
          case 'list': {
            const ListTag = block.ordered ? 'ol' : 'ul';
            return (
              <ListTag
                key={key}
                className={block.ordered ? 'bots-md-ol' : 'bots-md-ul'}
                {...(block.ordered && block.start !== 1 ? {start: block.start} : {})}
              >
                {block.items.map((item, itemIdx) => (
                  <li key={`${key}-i${itemIdx}`}>
                    {renderInlineMultiline(item, `${key}-i${itemIdx}`)}
                  </li>
                ))}
              </ListTag>
            );
          }
          case 'table':
            return (
              <div key={key} className="bots-md-table-wrap">
                <table className="bots-md-table">
                  <thead>
                    <tr>
                      {block.headers.map((cell, cIdx) => (
                        <th key={`${key}-h${cIdx}`}>{renderInlineLine(cell, `${key}-h${cIdx}`)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rIdx) => (
                      <tr key={`${key}-r${rIdx}`}>
                        {block.headers.map((_, cIdx) => (
                          <td key={`${key}-r${rIdx}-c${cIdx}`}>
                            {renderInlineLine(row[cIdx] ?? '', `${key}-r${rIdx}-c${cIdx}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'paragraph':
            return (
              <p key={key} className="bots-md-p">
                {renderInlineMultiline(block.text, key)}
              </p>
            );
        }
      })}
    </div>
  );
}
