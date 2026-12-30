import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CompositionEvent as ReactCompositionEvent,
} from 'react';
import {useNavigate, useParams} from 'react-router-dom';
import {
  Compass,
  FileText,
  ListBullets,
  MagnifyingGlass,
  Quotes,
  X,
} from '@phosphor-icons/react';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {useRegisterBotContext, useShellChrome} from '../shared/shell-chrome';
import {Btn, IconBtn} from '../shared/ui';
import {getTradeGuideMarkdown} from './content-bundle';
import {
  DEFAULT_TRADE_GUIDE_SECTION,
  TRADE_GUIDE_ARTICLES,
  TRADE_GUIDE_SECTIONS,
  getArticlesBySection,
  getTradeGuideSection,
  isTradeGuideSectionId,
  resolveTradeGuideArticle,
  tradeGuidePath,
  tradeGuideSourceLabel,
  type TradeGuideSectionId,
} from './manifest';
import {
  buildTradeGuideSearchIndex,
  parseTradeGuideMarkdown,
  searchTradeGuide,
  splitHighlightSegments,
  type MarkdownTocItem,
} from './markdown';
import {TradeGuideReader} from './TradeGuideReader';

const MOBILE_QUERY = '(max-width: 760px)';
const TOC_RETREAT_WIDTH = 960;
const DOC_LIST_RETREAT_WIDTH = 680;

function readIsMobileViewport(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(MOBILE_QUERY).matches
    : false;
}

function HighlightedText({text, query}: {text: string; query: string}) {
  const segments = splitHighlightSegments(text, query);
  return (
    <>
      {segments.map((seg, index) =>
        seg.matched
          ? <mark key={index} className="tg-hl">{seg.text}</mark>
          : <span key={index}>{seg.text}</span>,
      )}
    </>
  );
}

function TocNavList({
  items,
  activeId,
  onSelect,
}: {
  items: readonly MarkdownTocItem[];
  activeId: string;
  onSelect: (id: string) => void;
}) {
  if (!items.length) return null;
  return (
    <ul className="tg-toc-list">
      {items.map(item => (
        <li key={item.id}>
          <button
            type="button"
            className={`tg-toc-btn${item.level === 3 ? ' is-h3' : ''}${activeId === item.id ? ' is-active' : ''}`}
            aria-current={activeId === item.id ? 'location' : undefined}
            onClick={() => onSelect(item.id)}
          >
            {item.text}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function TradeGuidePage() {
  const params = useParams<{section?: string; slug?: string}>();
  const navigate = useNavigate();
  const {globalBotOpen, isCompactConcurrentViewport} = useShellChrome();

  const validParamSection = isTradeGuideSectionId(params.section) ? params.section : null;
  const activeSectionId: TradeGuideSectionId = validParamSection ?? DEFAULT_TRADE_GUIDE_SECTION;
  const section = useMemo(() => getTradeGuideSection(activeSectionId), [activeSectionId]);
  const sectionArticles = useMemo(() => getArticlesBySection(activeSectionId), [activeSectionId]);
  const activeArticle = useMemo(
    () => resolveTradeGuideArticle(activeSectionId, params.slug),
    [activeSectionId, params.slug],
  );

  // Normalize bare /trade-guide or unknown section slugs to canonical URL.
  useEffect(() => {
    if (!validParamSection) {
      navigate(tradeGuidePath(activeSectionId, activeArticle?.slug), {replace: true});
      return;
    }
    if (params.slug && activeArticle && params.slug.toLowerCase() !== activeArticle.slug.toLowerCase()) {
      navigate(tradeGuidePath(activeSectionId, activeArticle.slug), {replace: true});
    }
  }, [validParamSection, params.slug, activeSectionId, activeArticle, navigate]);

  const parsedDoc = useMemo(() => {
    if (!activeArticle) return null;
    return parseTradeGuideMarkdown(getTradeGuideMarkdown(activeArticle.contentFile));
  }, [activeArticle]);

  const searchIndex = useMemo(
    () => buildTradeGuideSearchIndex(TRADE_GUIDE_SECTIONS, TRADE_GUIDE_ARTICLES, getTradeGuideMarkdown),
    [],
  );

  const scriptCountByArticleKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const article of TRADE_GUIDE_ARTICLES) {
      const parsed = parseTradeGuideMarkdown(getTradeGuideMarkdown(article.contentFile));
      map.set(`${article.section}/${article.slug}`, parsed.scripts.length);
    }
    return map;
  }, []);

  // IME-safe search state: draftText mirrors input value immediately; committedQuery updates outside composition.
  const [draftQuery, setDraftQuery] = useState('');
  const [committedQuery, setCommittedQuery] = useState('');
  const composingRef = useRef(false);

  const [scriptOnly, setScriptOnly] = useState(false);
  const [activeTocId, setActiveTocId] = useState('');
  const [openDropdown, setOpenDropdown] = useState<'toc' | 'docs' | null>(null);
  const [isMobile, setIsMobile] = useState(readIsMobileViewport);
  const [workbenchWidth, setWorkbenchWidth] = useState(0);

  const workbenchRef = useRef<HTMLDivElement>(null);
  const readerScrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const drawerSearchInputRef = useRef<HTMLInputElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const tocTriggerRef = useRef<HTMLButtonElement>(null);
  const docsTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(MOBILE_QUERY);
    const sync = () => setIsMobile(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  useLayoutEffect(() => {
    const el = workbenchRef.current;
    if (!el) return;
    const update = () => setWorkbenchWidth(Math.round(el.getBoundingClientRect().width));
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect.width;
      if (typeof width === 'number' && width > 0) setWorkbenchWidth(Math.round(width));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Register reading context for Global Bot sidebar.
  useRegisterBotContext(
    useMemo(() => {
      if (activeArticle) {
        return {
          scopeKey: `trade-guide:${activeSectionId}:${activeArticle.slug}`,
          label: `外贸知识库 · ${activeArticle.title}`,
          kindLabel: '外贸知识库',
          summary: `${section.label} · ${activeArticle.summary}`,
        };
      }
      return {
        scopeKey: `trade-guide:${activeSectionId}`,
        label: `外贸知识库 · ${section.label}`,
        kindLabel: '外贸知识库',
        summary: section.description,
      };
    }, [activeSectionId, activeArticle, section.label, section.description]),
  );

  // Reset article-local UI state when switching section or article.
  useEffect(() => {
    setScriptOnly(false);
    setOpenDropdown(null);
    setActiveTocId(parsedDoc?.toc[0]?.id ?? '');
    if (readerScrollRef.current) readerScrollRef.current.scrollTop = 0;
  }, [activeSectionId, activeArticle?.slug, parsedDoc]);

  // Close floating dropdowns on outside pointerdown or Escape, and handle Ctrl/Cmd+K search focus.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (searchInputRef.current && searchInputRef.current.offsetParent !== null) {
          searchInputRef.current.focus();
          searchInputRef.current.select();
        } else {
          setOpenDropdown('docs');
          requestAnimationFrame(() => drawerSearchInputRef.current?.focus());
        }
        return;
      }
      if (event.key === 'Escape' && openDropdown && !document.querySelector('[aria-modal="true"]')) {
        event.preventDefault();
        const trigger = openDropdown === 'toc' ? tocTriggerRef.current : docsTriggerRef.current;
        setOpenDropdown(null);
        trigger?.focus({preventScroll: true});
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [openDropdown]);

  useEffect(() => {
    if (!openDropdown) return;
    if (openDropdown === 'docs') {
      drawerSearchInputRef.current?.focus({preventScroll: true});
    } else {
      dropdownRef.current?.querySelector<HTMLElement>('button:enabled')?.focus({preventScroll: true});
    }
  }, [openDropdown]);

  useEffect(() => {
    if (!openDropdown) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !dropdownRef.current?.contains(event.target) &&
        !(event.target instanceof Element && event.target.closest('[data-tg-dropdown-trigger]'))
      ) {
        setOpenDropdown(null);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [openDropdown]);

  // Scroll-spy for active heading highlight in TOC.
  useEffect(() => {
    const container = readerScrollRef.current;
    if (!container || !parsedDoc?.toc.length || scriptOnly) return;
    const onScroll = () => {
      const topRef = container.getBoundingClientRect().top + 56;
      let current = parsedDoc.toc[0].id;
      for (const item of parsedDoc.toc) {
        const heading = document.getElementById(item.id);
        if (heading && heading.getBoundingClientRect().top <= topRef) {
          current = item.id;
        }
      }
      setActiveTocId(prev => (prev === current ? prev : current));
    };
    container.addEventListener('scroll', onScroll, {passive: true});
    return () => container.removeEventListener('scroll', onScroll);
  }, [parsedDoc, scriptOnly]);

  const searchHits = useMemo(
    () => (committedQuery.trim() ? searchTradeGuide(searchIndex, committedQuery) : []),
    [searchIndex, committedQuery],
  );
  const hasSearchQuery = committedQuery.trim().length > 0;
  const showSearchEmpty = hasSearchQuery && searchHits.length === 0;
  const isUpcoming = !activeArticle;
  const scriptCount = parsedDoc?.scripts.length ?? 0;

  // Concurrent retreat policy (1:1 aligned with DESIGN.md section 4 & PAUL-15 final HTML).
  const tocRetreated =
    isMobile ||
    (globalBotOpen && isCompactConcurrentViewport) ||
    (workbenchWidth > 0 && workbenchWidth < TOC_RETREAT_WIDTH);
  const docListRetreated =
    isMobile || (workbenchWidth > 0 && workbenchWidth < DOC_LIST_RETREAT_WIDTH);

  useEffect(() => {
    if (!tocRetreated && openDropdown === 'toc') setOpenDropdown(null);
    if (!docListRetreated && openDropdown === 'docs') setOpenDropdown(null);
  }, [tocRetreated, docListRetreated, openDropdown]);

  const handleSearchChange = useCallback((value: string) => {
    setDraftQuery(value);
    if (!composingRef.current) {
      setCommittedQuery(value);
    }
  }, []);

  const handleCompositionStart = useCallback(() => {
    composingRef.current = true;
  }, []);

  const handleCompositionEnd = useCallback((event: ReactCompositionEvent<HTMLInputElement>) => {
    composingRef.current = false;
    const nextValue = event.currentTarget.value;
    setDraftQuery(nextValue);
    setCommittedQuery(nextValue);
  }, []);

  const resetSearch = useCallback(() => {
    composingRef.current = false;
    setDraftQuery('');
    setCommittedQuery('');
  }, []);

  const applyQuickQuery = useCallback((query: string) => {
    composingRef.current = false;
    setDraftQuery(query);
    setCommittedQuery(query);
  }, []);

  const selectArticle = useCallback(
    (targetSection: TradeGuideSectionId, slug: string) => {
      setOpenDropdown(null);
      navigate(tradeGuidePath(targetSection, slug));
    },
    [navigate],
  );

  const selectSection = useCallback(
    (targetSection: TradeGuideSectionId) => {
      setOpenDropdown(null);
      resetSearch();
      const first = getArticlesBySection(targetSection)[0];
      navigate(tradeGuidePath(targetSection, first?.slug));
    },
    [navigate, resetSearch],
  );

  const scrollToHeading = useCallback((headingId: string) => {
    setActiveTocId(headingId);
    setOpenDropdown(null);
    const reader = readerScrollRef.current;
    const heading = document.getElementById(headingId);
    if (!reader || !heading) return;
    const offset =
      heading.getBoundingClientRect().top - reader.getBoundingClientRect().top + reader.scrollTop - 16;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    reader.scrollTo({top: Math.max(0, offset), behavior: reduced ? 'auto' : 'smooth'});
  }, []);

  const showRightToc = Boolean(parsedDoc && parsedDoc.toc.length > 0 && !isUpcoming && !showSearchEmpty && !scriptOnly && !tocRetreated);
  const showTocButton = Boolean(parsedDoc && parsedDoc.toc.length > 0 && !isUpcoming && !showSearchEmpty && !scriptOnly && tocRetreated);
  const showScriptButton = Boolean(activeArticle && scriptCount > 0 && !isUpcoming && !showSearchEmpty);

  const renderArticleListItems = () => {
    if (hasSearchQuery) {
      if (!searchHits.length) {
        return <div className="tg-search-hit-count">无匹配文档</div>;
      }
      return (
        <>
          <div className="tg-search-hit-count tg-tabular">跨板块找到 {searchHits.length} 篇匹配文档</div>
          {searchHits.map(hit => {
            const active = activeArticle?.slug === hit.article.slug && activeSectionId === hit.section.id;
            return (
              <button
                key={`${hit.section.id}/${hit.article.slug}`}
                type="button"
                className={`tg-doc-item${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => selectArticle(hit.section.id, hit.article.slug)}
              >
                <span className="tg-doc-item-title">
                  <HighlightedText text={hit.article.title} query={committedQuery}/>
                </span>
                <span className="tg-doc-item-meta">
                  <span>{hit.section.label}</span>
                  <span>·</span>
                  <span>
                    <HighlightedText text={hit.snippet} query={committedQuery}/>
                  </span>
                </span>
              </button>
            );
          })}
        </>
      );
    }

    return (
      <>
        <div className="tg-list-group-head">
          <span>{section.label}</span>
          <span className="tg-tabular">{sectionArticles.length} 篇</span>
        </div>
        {sectionArticles.length > 0 ? (
          sectionArticles.map(article => {
            const active = activeArticle?.slug === article.slug;
            const docScriptCount = scriptCountByArticleKey.get(`${article.section}/${article.slug}`) ?? 0;
            return (
              <button
                key={article.slug}
                type="button"
                className={`tg-doc-item${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => selectArticle(article.section, article.slug)}
              >
                <span className="tg-doc-item-title">{article.title}</span>
                <span className="tg-doc-item-meta tg-tabular">
                  <span>{article.readMinutes} 分钟</span>
                  {docScriptCount > 0 && <span>· {docScriptCount} 条话术</span>}
                </span>
              </button>
            );
          })
        ) : (
          <p className="tg-list-empty-note">当前板块整理中，可检索或切换「外贸销售」阅读已上线手册。</p>
        )}
      </>
    );
  };

  return (
    <div
      ref={workbenchRef}
      className={`tg-workbench${tocRetreated ? ' is-toc-retreated' : ''}${docListRetreated ? ' is-doc-list-retreated' : ''}`}
      data-tg-section={activeSectionId}
    >
      <header className="tg-topbar">
        <div className="tg-crumbs">
          <span>外贸知识库</span>
          <span aria-hidden="true">/</span>
          <span className="tg-crumbs-cur">{section.label}</span>
          {activeArticle && !isUpcoming && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tg-tabular tg-crumbs-time">{activeArticle.readMinutes} 分钟阅读</span>
            </>
          )}
        </div>

        <div className="tg-topbar-right">
          {docListRetreated && (
            <button
              ref={docsTriggerRef}
              type="button"
              data-tg-dropdown-trigger="docs"
              className={`tg-btn quiet${openDropdown === 'docs' ? ' is-active' : ''}`}
              aria-expanded={openDropdown === 'docs'}
              onClick={() => setOpenDropdown(prev => (prev === 'docs' ? null : 'docs'))}
            >
              <FileText size={14} aria-hidden="true"/>
              <span>目录</span>
            </button>
          )}

          {showScriptButton && (
            <button
              type="button"
              className={`tg-btn${scriptOnly ? ' is-active' : ' quiet'}`}
              aria-pressed={scriptOnly}
              data-tg-script-only-toggle="true"
              onClick={() => {
                setScriptOnly(prev => !prev);
                setOpenDropdown(null);
              }}
            >
              <Quotes size={14} aria-hidden="true"/>
              <span>仅看话术</span>
              <span className="tg-btn-count tg-tabular">{scriptCount}</span>
            </button>
          )}

          {showTocButton && (
            <button
              ref={tocTriggerRef}
              type="button"
              data-tg-dropdown-trigger="toc"
              className={`tg-btn quiet${openDropdown === 'toc' ? ' is-active' : ''}`}
              aria-expanded={openDropdown === 'toc'}
              onClick={() => setOpenDropdown(prev => (prev === 'toc' ? null : 'toc'))}
            >
              <ListBullets size={14} aria-hidden="true"/>
              <span>大纲</span>
            </button>
          )}

          <ShellRightPanelToggle placement="header"/>
        </div>
      </header>

      <div className="tg-workspace">
        {!docListRetreated && (
          <aside className="tg-doc-list-col" aria-label="文档目录与站内检索">
            <div className="tg-search-box">
              <div className="tg-search-input-wrap">
                <MagnifyingGlass size={14} className="tg-search-ic" aria-hidden="true"/>
                <input
                  ref={searchInputRef}
                  type="text"
                  name="trade-guide-search"
                  autoComplete="off"
                  className="tg-search-input"
                  value={draftQuery}
                  onChange={e => handleSearchChange(e.target.value)}
                  onCompositionStart={handleCompositionStart}
                  onCompositionEnd={handleCompositionEnd}
                  onKeyDown={e => {
                    if (e.key === 'Escape' && !composingRef.current && draftQuery) {
                      e.preventDefault();
                      resetSearch();
                    }
                  }}
                  placeholder="搜索四板块文章或话术…"
                  aria-label="搜索外贸知识库"
                />
                {draftQuery && (
                  <button
                    type="button"
                    className="tg-search-clear"
                    aria-label="清空搜索"
                    onClick={resetSearch}
                  >
                    <X size={13} aria-hidden="true"/>
                  </button>
                )}
              </div>
            </div>
            <div className="tg-list-scroll">{renderArticleListItems()}</div>
          </aside>
        )}

        <div ref={readerScrollRef} className="tg-reader-scroll">
          {showSearchEmpty ? (
            <section className="tg-empty-panel" aria-label="无匹配结果">
              <div className="tg-empty-ic" aria-hidden="true">
                <MagnifyingGlass size={18}/>
              </div>
              <h2>未找到包含“{committedQuery.trim()}”的文档</h2>
              <p>
                可换用更短的业务关键词（例如 <strong>MOQ</strong>、<strong>破冰</strong>、
                <strong>WhatsApp</strong>），或清空搜索查看当前板块全部手册。
              </p>
              <div className="tg-empty-actions">
                <Btn onClick={resetSearch}>清空搜索词</Btn>
                <Btn quiet onClick={() => applyQuickQuery('MOQ')}>试搜“MOQ”</Btn>
                <Btn quiet onClick={() => applyQuickQuery('破冰')}>试搜“破冰”</Btn>
              </div>
            </section>
          ) : isUpcoming ? (
            <section className="tg-empty-panel" aria-label={`${section.label}待补充规划`}>
              <div className="tg-empty-ic" aria-hidden="true">
                <Compass size={18}/>
              </div>
              <h2>「{section.label}」板块内容整理中</h2>
              <p>{section.description} 本板块静态文档正在校对排版，即将随版本内置上线。</p>
              {section.roadmap.length > 0 && (
                <div className="tg-roadmap-list">
                  {section.roadmap.map(item => (
                    <div key={item.title} className="tg-roadmap-row">
                      <strong>{item.title}</strong>
                      <span className="tg-roadmap-tag">{item.tag}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="tg-empty-actions">
                <Btn onClick={() => selectSection('sales')}>先看已上线的「外贸销售」实战手册</Btn>
              </div>
            </section>
          ) : activeArticle && parsedDoc ? (
            <article className="tg-article">
              <header className="tg-art-head">
                <h1>{activeArticle.title}</h1>
                <div className="tg-art-meta-row tg-tabular">
                  <span className="tg-meta-chip">{section.label}</span>
                  <span className="tg-meta-chip">{tradeGuideSourceLabel(activeArticle.source)}</span>
                  <span>预计阅读 {activeArticle.readMinutes} 分钟</span>
                  {scriptCount > 0 && <span>含 {scriptCount} 段可复制话术</span>}
                  <span>最后修订 {activeArticle.updatedAt}</span>
                </div>
              </header>
              <TradeGuideReader
                doc={parsedDoc}
                scriptOnly={scriptOnly}
                onExitScriptOnly={() => setScriptOnly(false)}
              />
            </article>
          ) : null}
        </div>

        {showRightToc && parsedDoc && (
          <aside className="tg-toc-col" aria-label="本页大纲">
            <div className="tg-toc-title">
              <span>本页大纲</span>
              <span className="tg-tabular">{parsedDoc.toc.length} 节</span>
            </div>
            <TocNavList items={parsedDoc.toc} activeId={activeTocId} onSelect={scrollToHeading}/>
          </aside>
        )}
      </div>

      {openDropdown === 'toc' && parsedDoc && (
        <div ref={dropdownRef} className="tg-dropdown-pop" role="dialog" aria-label="本页大纲">
          <div className="tg-dropdown-head">
            <span>本页大纲</span>
            <IconBtn label="关闭大纲" onClick={() => setOpenDropdown(null)}>
              <X size={14} aria-hidden="true"/>
            </IconBtn>
          </div>
          <TocNavList items={parsedDoc.toc} activeId={activeTocId} onSelect={scrollToHeading}/>
        </div>
      )}

      {openDropdown === 'docs' && (
        <div ref={dropdownRef} className="tg-dropdown-pop" role="dialog" aria-label="板块文档目录">
          <div className="tg-dropdown-head">
            <span>{section.label} · 文档目录</span>
            <IconBtn label="关闭目录" onClick={() => setOpenDropdown(null)}>
              <X size={14} aria-hidden="true"/>
            </IconBtn>
          </div>
          <div className="tg-dropdown-search">
            <div className="tg-search-input-wrap">
              <MagnifyingGlass size={14} className="tg-search-ic" aria-hidden="true"/>
              <input
                ref={drawerSearchInputRef}
                type="text"
                name="trade-guide-drawer-search"
                autoComplete="off"
                className="tg-search-input"
                value={draftQuery}
                onChange={e => handleSearchChange(e.target.value)}
                onCompositionStart={handleCompositionStart}
                onCompositionEnd={handleCompositionEnd}
                placeholder="搜索四板块文章或话术…"
                aria-label="搜索外贸知识库"
              />
              {draftQuery && (
                <button
                  type="button"
                  className="tg-search-clear"
                  aria-label="清空搜索"
                  onClick={resetSearch}
                >
                  <X size={13} aria-hidden="true"/>
                </button>
              )}
            </div>
          </div>
          <div className="tg-dropdown-list">{renderArticleListItems()}</div>
        </div>
      )}
    </div>
  );
}
