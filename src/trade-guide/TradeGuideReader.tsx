import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CompositionEvent as ReactCompositionEvent,
} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowUpRight,
  Check,
  Copy,
  Info,
  MagnifyingGlass,
  MagnifyingGlassPlus,
  Warning,
  X,
} from '@phosphor-icons/react';
import {Btn} from '../shared/ui';
import {useStore} from '../shared/store-context';
import {resolveTradeGuideAssetUrl} from './content-bundle';
import {tradeGuidePath, type TradeGuideArticleMeta} from './manifest';
import type {InlineNode, MarkdownBlock, MarkdownScriptBlock, ParsedMarkdownDoc} from './markdown';
import {
  buildDocScriptEntries,
  filterSalesScripts,
  getAvailableScriptChips,
  splitScriptPlaceholders,
  type SalesScriptEntry,
  type SalesScriptScope,
} from './script-matrix';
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

function ScriptPlaceholderText({text}: {text: string}) {
  const segments = splitScriptPlaceholders(text);
  return (
    <>
      {segments.map((segment, index) =>
        segment.isSlot
          ? <span key={index} className="tg-script-slot" data-tg-script-slot="true">{segment.text}</span>
          : <Fragment key={index}>{segment.text}</Fragment>,
      )}
    </>
  );
}

function ScriptCard({
  uid,
  block,
  copied,
  onCopy,
  stageLabel,
  stageTone,
  sourceSlug,
  sourceTitle,
}: {
  uid: string;
  block: MarkdownScriptBlock;
  copied: boolean;
  onCopy: (uid: string, block: MarkdownScriptBlock) => void;
  stageLabel?: string;
  stageTone?: string;
  sourceSlug?: string;
  sourceTitle?: string;
}) {
  return (
    <section className="tg-script-card" aria-label={block.label}>
      <div className="tg-script-head">
        <span className="tg-script-label">
          {stageLabel && stageTone && (
            <span className={`tg-tone-pill is-${stageTone}`}>{stageLabel}</span>
          )}
          <span>{block.label}</span>
          <span className="tg-script-lang">{block.lang}</span>
        </span>
        <button
          type="button"
          className={`tg-copy-btn${copied ? ' is-copied' : ''}`}
          data-tg-copy-script={uid}
          onClick={() => onCopy(uid, block)}
        >
          {copied ? <Check size={13} weight="bold" aria-hidden="true"/> : <Copy size={13} aria-hidden="true"/>}
          <span>{copied ? '已复制' : '复制话术'}</span>
        </button>
      </div>
      <pre className="tg-script-text">
        <ScriptPlaceholderText text={block.text}/>
      </pre>
      {(block.note || (sourceSlug && sourceTitle)) && (
        <div className="tg-script-note">
          {block.note && (
            <span>
              使用要点：<ScriptPlaceholderText text={block.note}/>
            </span>
          )}
          {sourceSlug && sourceTitle && (
            <Link to={tradeGuidePath('sales', sourceSlug)} className="tg-script-source">
              <span>{sourceTitle}</span>
              <ArrowUpRight size={12} aria-hidden="true"/>
            </Link>
          )}
        </div>
      )}
    </section>
  );
}

export function TradeGuideReader({
  doc,
  article,
  contentFile,
  scriptOnly,
  scriptScope = 'current',
  onScriptScopeChange,
  selectedChip: controlledChip,
  onSelectedChipChange,
  salesScripts,
  scriptCountBySlug,
  showSopRoadmap = false,
  activeSlug,
  onOpenAllScripts,
  onExitScriptOnly,
}: {
  doc: ParsedMarkdownDoc;
  article?: TradeGuideArticleMeta;
  contentFile: string;
  scriptOnly: boolean;
  scriptScope?: SalesScriptScope;
  onScriptScopeChange?: (scope: SalesScriptScope) => void;
  selectedChip?: string;
  onSelectedChipChange?: (chipId: string) => void;
  salesScripts?: readonly SalesScriptEntry[];
  scriptCountBySlug?: ReadonlyMap<string, number>;
  showSopRoadmap?: boolean;
  activeSlug?: string;
  onOpenAllScripts?: () => void;
  onExitScriptOnly: () => void;
}) {
  const {notify} = useStore();
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copyStatusText, setCopyStatusText] = useState('');
  const [lightbox, setLightbox] = useState<TradeGuideLightboxState | null>(null);
  const [internalChip, setInternalChip] = useState('all');
  const selectedChip = controlledChip ?? internalChip;
  const setSelectedChip = useCallback(
    (nextChip: string) => {
      if (onSelectedChipChange) onSelectedChipChange(nextChip);
      else setInternalChip(nextChip);
    },
    [onSelectedChipChange],
  );
  const [draftFilterQuery, setDraftFilterQuery] = useState('');
  const [committedFilterQuery, setCommittedFilterQuery] = useState('');
  const composingRef = useRef(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copySeqRef = useRef(0);

  useEffect(() => {
    setCopiedId(null);
    setCopyStatusText('');
    setLightbox(null);
    if (!onSelectedChipChange) setInternalChip('all');
    composingRef.current = false;
    setDraftFilterQuery('');
    setCommittedFilterQuery('');
  }, [doc, onSelectedChipChange]);

  useEffect(() => {
    if (!scriptOnly) {
      setSelectedChip('all');
      composingRef.current = false;
      setDraftFilterQuery('');
      setCommittedFilterQuery('');
    }
  }, [scriptOnly, setSelectedChip]);

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const handleCopyScript = useCallback(async (uid: string, block: MarkdownScriptBlock) => {
    if (!block.text.trim()) return;
    const seq = ++copySeqRef.current;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('clipboard unavailable');
      }
      await navigator.clipboard.writeText(block.text);
      if (copySeqRef.current !== seq) return;
      setCopiedId(uid);
      setCopyStatusText(`已复制话术：${block.label}`);
      notify({text: '话术原文已复制到剪贴板', kind: 'success'});
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedId(current => (current === uid ? null : current));
      }, 1800);
    } catch {
      if (copySeqRef.current !== seq) return;
      setCopiedId(null);
      setCopyStatusText('未能复制，请手动选中话术文本复制。');
      notify({text: '未能复制到剪贴板，请手动选中话术文本复制。', kind: 'error'});
    }
  }, [notify]);

  const handleFilterChange = useCallback((value: string) => {
    setDraftFilterQuery(value);
    if (!composingRef.current) {
      setCommittedFilterQuery(value);
    }
  }, []);

  const handleFilterCompStart = useCallback(() => {
    composingRef.current = true;
  }, []);

  const handleFilterCompEnd = useCallback((event: ReactCompositionEvent<HTMLInputElement>) => {
    composingRef.current = false;
    const nextValue = event.currentTarget.value;
    setDraftFilterQuery(nextValue);
    setCommittedFilterQuery(nextValue);
  }, []);

  const clearScriptFilters = useCallback(() => {
    composingRef.current = false;
    setSelectedChip('all');
    setDraftFilterQuery('');
    setCommittedFilterQuery('');
  }, [setSelectedChip]);

  const hasSalesSectionCatalog = Boolean(salesScripts && salesScripts.length > 0);
  const activeScriptCatalog = useMemo<readonly SalesScriptEntry[]>(() => {
    if (hasSalesSectionCatalog && salesScripts) return salesScripts;
    if (article) return buildDocScriptEntries(article, doc.scripts);
    return doc.scripts.map(block => ({
      uid: `${activeSlug ?? 'doc'}::${block.id}`,
      block,
      articleSlug: activeSlug ?? 'doc',
      articleTitle: '',
      navIndex: '',
      stageLabel: '',
      tone: 'slate',
      matchedChips: [],
      searchableText: `${block.label} ${block.lang} ${block.note} ${block.text}`.toLowerCase(),
    }));
  }, [hasSalesSectionCatalog, salesScripts, article, doc.scripts, activeSlug]);

  const effectiveScope: SalesScriptScope = hasSalesSectionCatalog ? scriptScope : 'current';

  const availableChips = useMemo(
    () => getAvailableScriptChips(activeScriptCatalog, effectiveScope, activeSlug),
    [activeScriptCatalog, effectiveScope, activeSlug],
  );

  const effectiveChip = availableChips.some(c => c.id === selectedChip) ? selectedChip : 'all';

  const filteredScriptEntries = useMemo(
    () =>
      filterSalesScripts(activeScriptCatalog, {
        scope: effectiveScope,
        activeSlug,
        chipId: effectiveChip,
        query: committedFilterQuery,
      }),
    [activeScriptCatalog, effectiveScope, activeSlug, effectiveChip, committedFilterQuery],
  );

  const totalSalesScripts = salesScripts?.length ?? 0;

  if (scriptOnly) {
    const showScopeSwitch = hasSalesSectionCatalog && onScriptScopeChange;
    const totalInScope = effectiveScope === 'all' ? totalSalesScripts : doc.scripts.length;

    return (
      <div className="tg-prose">
        <span className="tg-sr-only" role="status" aria-live="polite">{copyStatusText}</span>

        <div className="tg-wide-wrap">
          <div className="tg-script-only-banner" data-tg-script-banner="true">
            <span className="tg-script-banner-meta">
              <strong>实战话术速查台</strong>
              <span aria-hidden="true">·</span>
              <span className="tg-tabular">
                当前显示 {filteredScriptEntries.length} / {totalInScope} 条
                {effectiveScope === 'all' ? '（全销售板块）' : '（本篇）'}
              </span>
            </span>

            <div className="tg-script-banner-actions">
              {showScopeSwitch && (
                <div className="tg-script-scope-seg" role="group" aria-label="话术范围切换">
                  <button
                    type="button"
                    className={`tg-scope-btn${effectiveScope === 'current' ? ' is-active' : ''}`}
                    aria-pressed={effectiveScope === 'current'}
                    data-tg-script-scope="current"
                    onClick={() => onScriptScopeChange('current')}
                  >
                    本篇 <span className="tg-tabular">({doc.scripts.length})</span>
                  </button>
                  <button
                    type="button"
                    className={`tg-scope-btn${effectiveScope === 'all' ? ' is-active' : ''}`}
                    aria-pressed={effectiveScope === 'all'}
                    data-tg-script-scope="all"
                    onClick={() => onScriptScopeChange('all')}
                  >
                    全销售板块 <span className="tg-tabular">({totalSalesScripts})</span>
                  </button>
                </div>
              )}
              <Btn onClick={onExitScriptOnly} className="tg-banner-btn">返回全文阅读</Btn>
            </div>
          </div>

          <div className="tg-script-filter-bar" data-tg-script-filter-bar="true">
            <div className="tg-script-chips" role="group" aria-label="按阶段或场景筛选话术">
              {availableChips.map(chip => (
                <button
                  key={chip.id}
                  type="button"
                  className={`tg-sc-chip${effectiveChip === chip.id ? ' is-active' : ''}`}
                  aria-pressed={effectiveChip === chip.id}
                  data-tg-script-chip={chip.id}
                  onClick={() => setSelectedChip(chip.id)}
                >
                  <span>{chip.label}</span>
                  <span className="tg-sc-chip-count tg-tabular">{chip.count}</span>
                </button>
              ))}
            </div>

            <div className="tg-script-search-wrap">
              <MagnifyingGlass size={14} className="tg-search-ic" aria-hidden="true"/>
              <input
                type="text"
                name="trade-guide-script-search"
                autoComplete="off"
                className="tg-search-input"
                data-tg-script-search="true"
                aria-label="筛选实战话术"
                value={draftFilterQuery}
                onChange={e => handleFilterChange(e.target.value)}
                onCompositionStart={handleFilterCompStart}
                onCompositionEnd={handleFilterCompEnd}
                onKeyDown={e => {
                  if (e.key === 'Escape' && !composingRef.current && draftFilterQuery) {
                    e.preventDefault();
                    e.stopPropagation();
                    setDraftFilterQuery('');
                    setCommittedFilterQuery('');
                  }
                }}
                placeholder="搜 CIF / MOQ / 砍价"
              />
              {draftFilterQuery && (
                <button
                  type="button"
                  className="tg-search-clear"
                  aria-label="清空话术筛选"
                  onClick={() => {
                    composingRef.current = false;
                    setDraftFilterQuery('');
                    setCommittedFilterQuery('');
                  }}
                >
                  <X size={13} aria-hidden="true"/>
                </button>
              )}
            </div>
          </div>

          {filteredScriptEntries.length > 0 ? (
            <div className="tg-script-matrix" data-tg-script-matrix="true">
              {filteredScriptEntries.map(entry => (
                <ScriptCard
                  key={entry.uid}
                  uid={entry.uid}
                  block={entry.block}
                  copied={copiedId === entry.uid}
                  onCopy={(uid, b) => void handleCopyScript(uid, b)}
                  stageLabel={effectiveScope === 'all' ? entry.stageLabel : undefined}
                  stageTone={effectiveScope === 'all' ? entry.tone : undefined}
                  sourceSlug={effectiveScope === 'all' ? entry.articleSlug : undefined}
                  sourceTitle={effectiveScope === 'all' ? entry.articleTitle : undefined}
                />
              ))}
            </div>
          ) : (
            <div className="tg-script-empty" role="status">
              <p className="tg-script-empty-title">当前筛选条件下暂无匹配话术</p>
              <div className="tg-script-banner-actions">
                <Btn onClick={clearScriptFilters}>重置筛选</Btn>
                {showScopeSwitch && effectiveScope === 'current' && (
                  <Btn quiet onClick={() => onScriptScopeChange('all')}>
                    切换到全销售板块 ({totalSalesScripts})
                  </Btn>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  const blocksToRender: readonly MarkdownBlock[] = doc.blocks;
  const firstFigureIndex = showSopRoadmap
    ? blocksToRender.findIndex(block => block.type === 'figure')
    : -1;

  return (
    <div className="tg-prose">
      <span className="tg-sr-only" role="status" aria-live="polite">{copyStatusText}</span>

      {showSopRoadmap && firstFigureIndex === -1 && (
        <TradeGuideRoadmap
          activeSlug={activeSlug}
          scriptCountBySlug={scriptCountBySlug}
          totalSalesScripts={totalSalesScripts}
          onOpenAllScripts={onOpenAllScripts}
        />
      )}

      {blocksToRender.map((block, index) => {
        const key = `blk-${index}`;
        const roadmapPrefix =
          showSopRoadmap && index === firstFigureIndex
            ? (
                <TradeGuideRoadmap
                  activeSlug={activeSlug}
                  scriptCountBySlug={scriptCountBySlug}
                  totalSalesScripts={totalSalesScripts}
                  onOpenAllScripts={onOpenAllScripts}
                />
              )
            : null;

        if (block.type === 'heading') {
          const HeadingTag = block.level <= 2 ? 'h2' : block.level === 3 ? 'h3' : 'h4';
          return (
            <div key={key} className="tg-prose-wrap">
              <HeadingTag id={block.id}>{renderInlineNodes(block.children, key)}</HeadingTag>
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
          const isTip = block.tone === 'tip';
          const toneClass = isWarn ? 'is-warn' : isTip ? 'is-tip' : 'is-info';
          return (
            <div key={key} className="tg-prose-wrap">
              <div className={`tg-callout ${toneClass}`} role={isWarn ? 'note' : undefined}>
                <span className="tg-callout-ic" aria-hidden="true">
                  {isWarn ? <Warning size={15}/> : isTip ? <Check size={15} weight="bold"/> : <Info size={15}/>}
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
          const uid = `${activeSlug ?? 'doc'}::${block.id}`;
          return (
            <div key={uid} className="tg-prose-wrap">
              <ScriptCard
                uid={uid}
                block={block}
                copied={copiedId === uid}
                onCopy={(id, b) => void handleCopyScript(id, b)}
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
