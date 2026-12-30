import {Fragment, useCallback, useEffect, useRef, useState} from 'react';
import {
  Check,
  Copy,
  Info,
  MagnifyingGlassPlus,
  Warning,
} from '@phosphor-icons/react';
import {Btn, Modal} from '../shared/ui';
import {useStore} from '../shared/store-context';
import {resolveTradeGuideAssetUrl} from './content-bundle';
import type {InlineNode, MarkdownBlock, MarkdownScriptBlock, ParsedMarkdownDoc} from './markdown';

function renderInlineNodes(nodes: readonly InlineNode[], keyPrefix: string) {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    if (node.type === 'text') return <Fragment key={key}>{node.text}</Fragment>;
    if (node.type === 'code') return <code key={key} className="tg-inline-code">{node.text}</code>;
    if (node.type === 'strong') return <strong key={key}>{renderInlineNodes(node.children, key)}</strong>;
    if (node.type === 'em') return <em key={key}>{renderInlineNodes(node.children, key)}</em>;
    if (node.type === 'link') {
      return (
        <a
          key={key}
          href={node.href}
          className="tg-link"
          target={node.external ? '_blank' : undefined}
          rel={node.external ? 'noopener noreferrer' : undefined}
        >
          {renderInlineNodes(node.children, key)}
        </a>
      );
    }
    return null;
  });
}

function ScriptCard({
  block,
  copied,
  onCopy,
}: {
  block: MarkdownScriptBlock;
  copied: boolean;
  onCopy: (block: MarkdownScriptBlock) => void;
}) {
  return (
    <section className="tg-script-card" aria-label={block.label}>
      <div className="tg-script-head">
        <span className="tg-script-label">
          <span>{block.label}</span>
          <span className="tg-script-lang">{block.lang}</span>
        </span>
        <button
          type="button"
          className={`tg-copy-btn${copied ? ' is-copied' : ''}`}
          data-tg-copy-script={block.id}
          onClick={() => onCopy(block)}
        >
          {copied ? <Check size={13} weight="bold" aria-hidden="true"/> : <Copy size={13} aria-hidden="true"/>}
          <span>{copied ? '已复制' : '复制话术'}</span>
        </button>
      </div>
      <pre className="tg-script-text">{block.text}</pre>
      {block.note && <div className="tg-script-note">使用要点：{block.note}</div>}
    </section>
  );
}

export function TradeGuideReader({
  doc,
  contentFile,
  scriptOnly,
  onExitScriptOnly,
}: {
  doc: ParsedMarkdownDoc;
  contentFile: string;
  scriptOnly: boolean;
  onExitScriptOnly: () => void;
}) {
  const {notify} = useStore();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyStatusText, setCopyStatusText] = useState('');
  const [lightbox, setLightbox] = useState<{src: string; alt: string; caption: string} | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copySeqRef = useRef(0);

  useEffect(() => {
    setCopiedId(null);
    setCopyStatusText('');
    setLightbox(null);
  }, [doc]);

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const handleCopyScript = useCallback(async (block: MarkdownScriptBlock) => {
    if (!block.text.trim()) return;
    const seq = ++copySeqRef.current;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(block.text);
      if (copySeqRef.current !== seq) return;
      setCopiedId(block.id);
      setCopyStatusText(`已复制话术：${block.label}`);
      notify({text: '话术原文已复制到剪贴板', kind: 'success'});
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedId(current => (current === block.id ? null : current));
      }, 1800);
    } catch {
      if (copySeqRef.current !== seq) return;
      setCopiedId(null);
      setCopyStatusText('未能复制，请手动选中话术文本复制。');
      notify({text: '未能复制到剪贴板，请手动选中话术文本复制。', kind: 'error'});
    }
  }, [notify]);

  const blocksToRender: readonly MarkdownBlock[] = scriptOnly ? doc.scripts : doc.blocks;

  return (
    <div className="tg-prose">
      <span className="tg-sr-only" role="status" aria-live="polite">{copyStatusText}</span>

      {scriptOnly && (
        <div className="tg-script-only-banner" data-tg-script-banner="true">
          <span>
            <strong>仅看话术模式</strong> · 已从本文抽取{' '}
            <span className="tg-tabular">{doc.scripts.length}</span> 条可直接复制的实战话术
          </span>
          <Btn onClick={onExitScriptOnly} className="tg-banner-btn">返回全文阅读</Btn>
        </div>
      )}

      {blocksToRender.map((block, index) => {
        const key = `blk-${index}`;
        if (block.type === 'heading') {
          if (block.level === 1) return <h2 key={key} id={block.id}>{renderInlineNodes(block.children, key)}</h2>;
          if (block.level === 2) return <h2 key={key} id={block.id}>{renderInlineNodes(block.children, key)}</h2>;
          if (block.level === 3) return <h3 key={key} id={block.id}>{renderInlineNodes(block.children, key)}</h3>;
          return <h4 key={key} id={block.id}>{renderInlineNodes(block.children, key)}</h4>;
        }
        if (block.type === 'paragraph') {
          return <p key={key}>{renderInlineNodes(block.children, key)}</p>;
        }
        if (block.type === 'list') {
          const Tag = block.ordered ? 'ol' : 'ul';
          return (
            <Tag key={key}>
              {block.items.map((item, idx) => (
                <li key={`${key}-li-${idx}`}>{renderInlineNodes(item, `${key}-li-${idx}`)}</li>
              ))}
            </Tag>
          );
        }
        if (block.type === 'callout') {
          const isWarn = block.tone === 'warn';
          return (
            <div key={key} className={`tg-callout${isWarn ? ' is-warn' : ''}`} role={isWarn ? 'note' : undefined}>
              <span className="tg-callout-ic" aria-hidden="true">
                {isWarn ? <Warning size={15}/> : <Info size={15}/>}
              </span>
              <div className="tg-callout-body">
                <strong>{block.title}</strong>
                {block.paragraphs.map((para, pIdx) => (
                  <p key={`${key}-p-${pIdx}`}>{renderInlineNodes(para, `${key}-p-${pIdx}`)}</p>
                ))}
              </div>
            </div>
          );
        }
        if (block.type === 'script') {
          return (
            <ScriptCard
              key={block.id}
              block={block}
              copied={copiedId === block.id}
              onCopy={b => void handleCopyScript(b)}
            />
          );
        }
        if (block.type === 'code') {
          return (
            <pre key={key} className="tg-code-block">
              <code>{block.code}</code>
            </pre>
          );
        }
        if (block.type === 'table') {
          return (
            <div key={key} className="tg-table-wrap" role="region" tabIndex={0} aria-label="横向可滚动表格">
              <table className="tg-table">
                <thead>
                  <tr>
                    {block.headers.map((header, hIdx) => (
                      <th key={`${key}-th-${hIdx}`} scope="col">
                        {renderInlineNodes(header, `${key}-th-${hIdx}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr key={`${key}-tr-${rIdx}`}>
                      {row.map((cell, cIdx) => (
                        <td key={`${key}-td-${rIdx}-${cIdx}`}>
                          {renderInlineNodes(cell, `${key}-td-${rIdx}-${cIdx}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        if (block.type === 'figure') {
          const resolvedUrl = resolveTradeGuideAssetUrl(block.src, contentFile);
          if (!resolvedUrl) return null;
          const caption = block.caption || block.alt;
          return (
            <figure key={key} className="tg-figure">
              <button
                type="button"
                className="tg-figure-trigger"
                data-tg-open-lightbox="true"
                aria-label={`放大查看：${caption}`}
                onClick={() => setLightbox({src: resolvedUrl, alt: block.alt, caption})}
              >
                <img
                  src={resolvedUrl}
                  alt={block.alt}
                  width={760}
                  height={192}
                  loading="lazy"
                  className="tg-figure-img"
                />
              </button>
              <figcaption className="tg-figure-foot">
                <span>{caption}</span>
                <span className="tg-zoom-hint">
                  <MagnifyingGlassPlus size={13} aria-hidden="true"/>
                  <span>点击放大</span>
                </span>
              </figcaption>
            </figure>
          );
        }
        if (block.type === 'hr') {
          return <hr key={key} className="tg-hr"/>;
        }
        return null;
      })}

      {lightbox && (
        <Modal
          title={lightbox.caption || '大图预览'}
          subtitle="按 Esc 或点击遮罩关闭预览。"
          wide
          className="tg-lightbox-modal"
          onClose={() => setLightbox(null)}
        >
          <div className="tg-lightbox-body">
            <img
              src={lightbox.src}
              alt={lightbox.alt}
              width={760}
              height={192}
              className="tg-lightbox-img"
            />
          </div>
        </Modal>
      )}
    </div>
  );
}
