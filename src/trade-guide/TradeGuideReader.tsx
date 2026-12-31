import {Fragment, useCallback, useEffect, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {
  Check,
  Copy,
  Info,
  MagnifyingGlassPlus,
  Warning,
} from '@phosphor-icons/react';
import {Btn} from '../shared/ui';
import {useStore} from '../shared/store-context';
import {resolveTradeGuideAssetUrl} from './content-bundle';
import type {InlineNode, MarkdownBlock, MarkdownScriptBlock, ParsedMarkdownDoc} from './markdown';
import {TradeGuideLightbox, type TradeGuideLightboxState} from './TradeGuideLightbox';
import {TradeGuideRoadmap} from './TradeGuideRoadmap';

function renderInlineNodes(nodes: readonly InlineNode[], keyPrefix: string) {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    if (node.type === 'text') return <Fragment key={key}>{node.text}</Fragment>;
    if (node.type === 'code') return <code key={key} className="tg-inline-code">{node.text}</code>;
    if (node.type === 'strong') return <strong key={key}>{renderInlineNodes(node.children, key)}</strong>;
    if (node.type === 'em') return <em key={key}>{renderInlineNodes(node.children, key)}</em>;
    if (node.type === 'link') {
      if (!node.external && node.href.startsWith('/')) {
        return (
          <Link key={key} to={node.href} className="tg-link">
            {renderInlineNodes(node.children, key)}
          </Link>
        );
      }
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
  showSopRoadmap = false,
  activeSlug,
  onExitScriptOnly,
}: {
  doc: ParsedMarkdownDoc;
  contentFile: string;
  scriptOnly: boolean;
  showSopRoadmap?: boolean;
  activeSlug?: string;
  onExitScriptOnly: () => void;
}) {
  const {notify} = useStore();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyStatusText, setCopyStatusText] = useState('');
  const [lightbox, setLightbox] = useState<TradeGuideLightboxState | null>(null);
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
  const firstFigureIndex =
    showSopRoadmap && !scriptOnly
      ? blocksToRender.findIndex(block => block.type === 'figure')
      : -1;

  return (
    <div className="tg-prose">
      <span className="tg-sr-only" role="status" aria-live="polite">{copyStatusText}</span>

      {scriptOnly && (
        <div className="tg-prose-wrap">
          <div className="tg-script-only-banner" data-tg-script-banner="true">
            <span>
              <strong>仅看话术模式</strong> · 已从本文抽取{' '}
              <span className="tg-tabular">{doc.scripts.length}</span> 条可直接复制的实战话术
            </span>
            <Btn onClick={onExitScriptOnly} className="tg-banner-btn">返回全文阅读</Btn>
          </div>
        </div>
      )}

      {showSopRoadmap && !scriptOnly && firstFigureIndex === -1 && (
        <TradeGuideRoadmap activeSlug={activeSlug}/>
      )}

      {blocksToRender.map((block, index) => {
        const key = `blk-${index}`;
        const roadmapPrefix =
          showSopRoadmap && !scriptOnly && index === firstFigureIndex
            ? <TradeGuideRoadmap activeSlug={activeSlug}/>
            : null;

        if (block.type === 'heading') {
          const HeadingTag = block.level <= 2 ? 'h2' : block.level === 3 ? 'h3' : 'h4';
          return (
            <div key={key} className="tg-prose-wrap">
              <HeadingTag id={block.id}>
                {block.number && <span className="tg-heading-num">{block.number}</span>}{' '}
                {renderInlineNodes(block.children, key)}
              </HeadingTag>
            </div>
          );
        }
        if (block.type === 'paragraph') {
          return (
            <div key={key} className="tg-prose-wrap">
              <p>{renderInlineNodes(block.children, key)}</p>
            </div>
          );
        }
        if (block.type === 'list') {
          const Tag = block.ordered ? 'ol' : 'ul';
          return (
            <div key={key} className="tg-prose-wrap">
              <Tag>
                {block.items.map((item, idx) => (
                  <li key={`${key}-li-${idx}`}>{renderInlineNodes(item, `${key}-li-${idx}`)}</li>
                ))}
              </Tag>
            </div>
          );
        }
        if (block.type === 'callout') {
          const isWarn = block.tone === 'warn';
          return (
            <div key={key} className="tg-prose-wrap">
              <div className={`tg-callout${isWarn ? ' is-warn' : ''}`} role={isWarn ? 'note' : undefined}>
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
            </div>
          );
        }
        if (block.type === 'script') {
          return (
            <div key={block.id} className="tg-prose-wrap">
              <ScriptCard
                block={block}
                copied={copiedId === block.id}
                onCopy={b => void handleCopyScript(b)}
              />
            </div>
          );
        }
        if (block.type === 'code') {
          return (
            <div key={key} className="tg-prose-wrap">
              <pre className="tg-code-block">
                <code>{block.code}</code>
              </pre>
            </div>
          );
        }
        if (block.type === 'table') {
          return (
            <div key={key} className="tg-wide-wrap">
              <div className="tg-table-wrap" role="region" tabIndex={0} aria-label="横向可滚动表格">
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
            </div>
          );
        }
        if (block.type === 'figure') {
          const resolvedUrl = resolveTradeGuideAssetUrl(block.src, contentFile);
          if (!resolvedUrl) return roadmapPrefix;
          const caption = block.caption || block.alt;
          return (
            <Fragment key={key}>
              {roadmapPrefix}
              <div className="tg-wide-wrap">
                <figure className="tg-figure">
                  <figcaption className="tg-figure-toolbar">
                    <span className="tg-figure-caption">{caption}</span>
                    <button
                      type="button"
                      className="tg-zoom-hint"
                      aria-label={`全屏缩放查看：${caption}`}
                      onClick={() => setLightbox({src: resolvedUrl, alt: block.alt, caption})}
                    >
                      <MagnifyingGlassPlus size={14} aria-hidden="true"/>
                      <span>全屏缩放 / 拖拽</span>
                    </button>
                  </figcaption>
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
                      loading="lazy"
                      className="tg-figure-img"
                    />
                  </button>
                </figure>
              </div>
            </Fragment>
          );
        }
        if (block.type === 'hr') {
          return (
            <div key={key} className="tg-prose-wrap">
              <hr className="tg-hr"/>
            </div>
          );
        }
        return null;
      })}

      {lightbox && (
        <TradeGuideLightbox image={lightbox} onClose={() => setLightbox(null)}/>
      )}
    </div>
  );
}
