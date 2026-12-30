import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CompositionEvent as ReactCompositionEvent,
} from 'react';
import {Link, useNavigate, useParams} from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Compass,
  List,
  ListBullets,
  MagnifyingGlass,
  Quotes,
  X,
} from '@phosphor-icons/react';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {useRegisterBotContext} from '../shared/shell-chrome';
import {Btn, IconBtn} from '../shared/ui';
import {getTradeGuideMarkdown} from './content-bundle';
import {
  SALES_SOP_ROADMAP_STEPS,
  TRADE_GUIDE_ARTICLES,
  TRADE_GUIDE_SECTIONS,
  getAdjacentTradeGuideArticles,
  getArticlesBySection,
  getGroupedTradeGuideArticles,
  resolveTradeGuideRoute,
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
import {
  buildSalesScriptCatalog,
  getSalesStepChipId,
  getSalesStepTone,
  type SalesScriptScope,
} from './script-matrix';
import {TradeGuideReader} from './TradeGuideReader';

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

function TocLinkList({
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
            className={`tg-toc-link${item.level === 3 ? ' is-h3' : ''}${activeId === item.id ? ' is-active' : ''}`}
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

  const routeState = useMemo(
    () => resolveTradeGuideRoute(params.section, params.slug),
    [params.section, params.slug],
  );
  const {
    sectionId: activeSectionId,
    section,
    articles: sectionArticles,
    article: activeArticle,
    canonicalPath,
    needsRedirect,
  } = routeState;

  useEffect(() => {
    if (needsRedirect) {
      navigate(canonicalPath, {replace: true});
    }
  }, [needsRedirect, canonicalPath, navigate]);

  const parsedDoc = useMemo(() => {
    if (!activeArticle) return null;
    return parseTradeGuideMarkdown(getTradeGuideMarkdown(activeArticle.contentFile));
  }, [activeArticle]);

  const searchIndex = useMemo(
    () => buildTradeGuideSearchIndex(TRADE_GUIDE_SECTIONS, TRADE_GUIDE_ARTICLES, getTradeGuideMarkdown),
    [],
  );

  const {scriptCountByArticleKey, salesScriptCountBySlug, salesScriptCatalog} = useMemo(() => {
    const byKey = new Map<string, number>();
    const bySalesSlug = new Map<string, number>();
    for (const article of TRADE_GUIDE_ARTICLES) {
      const parsed = parseTradeGuideMarkdown(getTradeGuideMarkdown(article.contentFile));
      byKey.set(`${article.section}/${article.slug}`, parsed.scripts.length);
      if (article.section === 'sales') {
        bySalesSlug.set(article.slug, parsed.scripts.length);
      }
    }
    const catalog = buildSalesScriptCatalog(getArticlesBySection('sales'), getTradeGuideMarkdown);
    return {
      scriptCountByArticleKey: byKey,
      salesScriptCountBySlug: bySalesSlug,
      salesScriptCatalog: catalog,
    };
  }, []);

  // Build ordered drawer groups: active section groups first, followed by the remaining sections (all 23 docs).
  const drawerGroups = useMemo(() => {
    const activeGroups = getGroupedTradeGuideArticles(activeSectionId);
    const otherGroups = TRADE_GUIDE_SECTIONS
      .filter(sec => sec.id !== activeSectionId)
      .flatMap(sec => getGroupedTradeGuideArticles(sec.id));
    return [...activeGroups, ...otherGroups];
  }, [activeSectionId]);

  const adjacent = useMemo(
    () => getAdjacentTradeGuideArticles(activeSectionId, activeArticle?.slug),
    [activeSectionId, activeArticle?.slug],
  );

  // IME-safe search state: draftQuery mirrors input value immediately; committedQuery updates outside composition.
  const [draftQuery, setDraftQuery] = useState('');
  const [committedQuery, setCommittedQuery] = useState('');
  const composingRef = useRef(false);

  const [scriptOnly, setScriptOnly] = useState(false);
  const [scriptScope, setScriptScope] = useState<SalesScriptScope>('current');
  const [scriptChip, setScriptChip] = useState('all');
  const [activeTocId, setActiveTocId] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [tocPinned, setTocPinned] = useState(false);

  const preserveScriptNavRef = useRef<{scope: SalesScriptScope; chip: string} | null>(null);
  const readerScrollRef = useRef<HTMLDivElement>(null);
  const drawerSearchInputRef = useRef<HTMLInputElement>(null);
  const drawerTriggerRef = useRef<HTMLButtonElement>(null);
  const tocTriggerRef = useRef<HTMLButtonElement>(null);
  const tocRegionRef = useRef<HTMLElement>(null);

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

  // Reset article-local UI state when switching section or article (unless rail navigation preserves script mode).
  useEffect(() => {
    const preserved = preserveScriptNavRef.current;
    preserveScriptNavRef.current = null;
    if (preserved && activeSectionId === 'sales') {
      setScriptOnly(true);
      setScriptScope(preserved.scope);
      setScriptChip(preserved.chip);
    } else {
      setScriptOnly(false);
      setScriptScope('current');
      setScriptChip('all');
    }
    setDrawerOpen(false);
    setTocPinned(false);
    setActiveTocId(parsedDoc?.toc[0]?.id ?? '');
    if (readerScrollRef.current) readerScrollRef.current.scrollTop = 0;
  }, [activeSectionId, activeArticle?.slug, parsedDoc]);

  const closeDrawer = useCallback((restoreFocus = true) => {
    setDrawerOpen(false);
    if (restoreFocus) {
      requestAnimationFrame(() => drawerTriggerRef.current?.focus({preventScroll: true}));
    }
  }, []);

  const closeToc = useCallback((restoreFocus = true) => {
    setTocPinned(false);
    if (restoreFocus) {
      requestAnimationFrame(() => tocTriggerRef.current?.focus({preventScroll: true}));
    }
  }, []);

  // Keyboard shortcuts: Ctrl/Cmd+K opens drawer & focuses search; Escape closes drawer or pinned TOC.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setTocPinned(false);
        setDrawerOpen(true);
        requestAnimationFrame(() => {
          drawerSearchInputRef.current?.focus();
          drawerSearchInputRef.current?.select();
        });
        return;
      }
      if (event.key === 'Escape' && !document.querySelector('[data-tg-lightbox="true"]')) {
        if (drawerOpen) {
          event.preventDefault();
          closeDrawer(true);
        } else if (tocPinned) {
          event.preventDefault();
          closeToc(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawerOpen, tocPinned, closeDrawer, closeToc]);

  useEffect(() => {
    if (!drawerOpen) return;
    requestAnimationFrame(() => drawerSearchInputRef.current?.focus({preventScroll: true}));
  }, [drawerOpen]);

  useEffect(() => {
    if (!tocPinned) return;
    requestAnimationFrame(() => {
      tocRegionRef.current?.querySelector<HTMLElement>('.tg-toc-link')?.focus({preventScroll: true});
    });
  }, [tocPinned]);

  // Close pinned TOC on outside pointerdown.
  useEffect(() => {
    if (!tocPinned) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !tocRegionRef.current?.contains(event.target) &&
        !(event.target instanceof Element && event.target.closest('[data-tg-dropdown-trigger="toc"]'))
      ) {
        setTocPinned(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [tocPinned]);

  // Scroll-spy for active heading highlight in floating progress-bar TOC.
  useEffect(() => {
    const container = readerScrollRef.current;
    if (!container || !parsedDoc?.toc.length || scriptOnly) return;
    const onScroll = () => {
      const topRef = container.getBoundingClientRect().top + 72;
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
  const isUpcoming = !activeArticle;
  const scriptCount = parsedDoc?.scripts.length ?? 0;
  const isSalesSection = activeSectionId === 'sales';
  const showTocControls = Boolean(parsedDoc && parsedDoc.toc.length > 0 && !isUpcoming && !scriptOnly);
  const showScriptButton = Boolean(
    activeArticle && !isUpcoming && (scriptCount > 0 || (isSalesSection && salesScriptCatalog.length > 0)),
  );
  const showSopRoadmap = isSalesSection && activeArticle?.slug === 'chat-sop-overview';
  const showMicroRail = Boolean(
    isSalesSection && !isUpcoming && activeArticle && (activeArticle.slug !== 'chat-sop-overview' || scriptOnly),
  );

  const openAllSalesScripts = useCallback(() => {
    setScriptScope('all');
    setScriptChip('all');
    setScriptOnly(true);
    setTocPinned(false);
    if (readerScrollRef.current) readerScrollRef.current.scrollTop = 0;
  }, []);

  const handleMicroRailNavigate = useCallback(
    (targetSlug: string) => {
      if (scriptOnly) {
        const nextScope: SalesScriptScope =
          targetSlug === 'chat-sop-overview' ? 'current' : scriptScope;
        const nextChip =
          nextScope === 'all' && targetSlug !== 'chat-sop-overview'
            ? getSalesStepChipId(targetSlug)
            : 'all';
        setScriptScope(nextScope);
        setScriptChip(nextChip);
        if (activeArticle?.slug === targetSlug) {
          return;
        }
        preserveScriptNavRef.current = {scope: nextScope, chip: nextChip};
      }
      navigate(tradeGuidePath('sales', targetSlug));
    },
    [scriptOnly, scriptScope, activeArticle?.slug, navigate],
  );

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
      setDrawerOpen(false);
      navigate(tradeGuidePath(targetSection, slug));
    },
    [navigate],
  );

  const selectSection = useCallback(
    (targetSection: TradeGuideSectionId) => {
      setDrawerOpen(false);
      resetSearch();
      const first = getArticlesBySection(targetSection)[0];
      navigate(tradeGuidePath(targetSection, first?.slug));
    },
    [navigate, resetSearch],
  );

  const scrollToHeading = useCallback((headingId: string) => {
    setActiveTocId(headingId);
    setTocPinned(false);
    const reader = readerScrollRef.current;
    const heading = document.getElementById(headingId);
    if (!reader || !heading) return;
    const offset =
      heading.getBoundingClientRect().top - reader.getBoundingClientRect().top + reader.scrollTop - 20;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    reader.scrollTo({top: Math.max(0, offset), behavior: reduced ? 'auto' : 'smooth'});
  }, []);

  return (
    <div className="tg-workbench" data-tg-section={activeSectionId}>
      <header className="tg-topbar">
        <div className="tg-topbar-left">
          <button
            ref={drawerTriggerRef}
            type="button"
            data-tg-dropdown-trigger="docs"
            className={`tg-btn${drawerOpen ? ' is-active' : ''}`}
            aria-expanded={drawerOpen}
            aria-controls="tg-directory-drawer"
            onClick={() => {
              setTocPinned(false);
              setDrawerOpen(prev => !prev);
            }}
          >
            <List size={14} aria-hidden="true"/>
            <span>目录</span>
            <span className="tg-btn-count tg-tabular">{sectionArticles.length}</span>
          </button>

          <div className="tg-crumbs">
            <span className="tg-crumbs-root">外贸知识库</span>
            <span className="tg-crumbs-root" aria-hidden="true">/</span>
            <span className="tg-crumbs-sec">{section.label}</span>
            {activeArticle && !isUpcoming && (
              <>
                <span className="tg-crumbs-sec" aria-hidden="true">/</span>
                <span className="tg-crumbs-cur">{activeArticle.shortTitle ?? activeArticle.title}</span>
              </>
            )}
          </div>
        </div>

        <div className="tg-topbar-right">
          {showScriptButton && (
            <button
              type="button"
              className={`tg-btn${scriptOnly ? ' is-active' : ' quiet'}`}
              aria-pressed={scriptOnly}
              data-tg-script-only-toggle="true"
              onClick={() => {
                setScriptOnly(prev => {
                  const next = !prev;
                  if (next) {
                    setScriptScope(scriptCount > 0 ? 'current' : 'all');
                  }
                  return next;
                });
                setTocPinned(false);
              }}
            >
              <Quotes size={14} aria-hidden="true"/>
              <span>仅看话术</span>
              <span className="tg-btn-count tg-tabular">
                {scriptCount > 0 ? scriptCount : salesScriptCatalog.length}
              </span>
            </button>
          )}

          {showTocControls && (
            <button
              ref={tocTriggerRef}
              type="button"
              data-tg-dropdown-trigger="toc"
              className={`tg-btn quiet${tocPinned ? ' is-active' : ''}`}
              aria-label="本页大纲"
              aria-expanded={tocPinned}
              aria-controls="tg-toc-popover"
              onClick={() => {
                setDrawerOpen(false);
                setTocPinned(prev => !prev);
              }}
            >
              <ListBullets size={14} aria-hidden="true"/>
              <span className="tg-toc-trigger-label">大纲</span>
            </button>
          )}

          <ShellRightPanelToggle placement="header"/>
        </div>
      </header>

      {showMicroRail && (
        <nav
          className="tg-micro-rail"
          aria-label="八步微缩进度轨"
          data-tg-micro-rail="true"
        >
          <button
            type="button"
            className={`tg-rail-step${activeArticle?.slug === 'chat-sop-overview' ? ' is-active' : ''}`}
            data-tg-rail-step="0"
            aria-current={activeArticle?.slug === 'chat-sop-overview' ? 'step' : undefined}
            onClick={() => handleMicroRailNavigate('chat-sop-overview')}
          >
            <span className="tg-rail-code tg-tabular">00</span>
            <span>总览</span>
          </button>
          <span className="tg-rail-sep" aria-hidden="true"/>
          {SALES_SOP_ROADMAP_STEPS.map(step => {
            const isActive = activeArticle?.slug === step.slug;
            const tone = getSalesStepTone(step.step);
            return (
              <button
                key={step.slug}
                type="button"
                className={`tg-rail-step${isActive ? ' is-active' : ''}`}
                data-tg-rail-step={step.step}
                aria-current={isActive ? 'step' : undefined}
                onClick={() => handleMicroRailNavigate(step.slug)}
              >
                <span className={`tg-rail-dot is-${tone}`} aria-hidden="true"/>
                <span className="tg-rail-code tg-tabular">{step.code}</span>
                <span>{step.name}</span>
              </button>
            );
          })}
        </nav>
      )}

      <div className="tg-workspace">
        {drawerOpen && (
          <div
            className="tg-drawer-backdrop"
            aria-hidden="true"
            onClick={() => closeDrawer(true)}
          />
        )}

        <aside
          id="tg-directory-drawer"
          className={`tg-drawer${drawerOpen ? ' is-open' : ''}`}
          role="dialog"
          aria-label="外贸知识库目录"
          aria-hidden={!drawerOpen}
          inert={!drawerOpen ? true : undefined}
        >
          <div className="tg-drawer-head">
            <div className="tg-drawer-title-row">
              <strong className="tg-drawer-title">
                外贸知识库 · 全部 <span className="tg-tabular">{TRADE_GUIDE_ARTICLES.length}</span> 篇
              </strong>
              <IconBtn label="关闭目录" compact onClick={() => closeDrawer(true)}>
                <X size={14} aria-hidden="true"/>
              </IconBtn>
            </div>
            <div className="tg-search-input-wrap">
              <MagnifyingGlass size={14} className="tg-search-ic" aria-hidden="true"/>
              <input
                ref={drawerSearchInputRef}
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
                    e.stopPropagation();
                    resetSearch();
                  }
                }}
                placeholder="跨四板块快搜标题或关键词…"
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

          <div className="tg-drawer-scroll" data-tg-drawer-list="true">
            {hasSearchQuery ? (
              searchHits.length > 0 ? (
                <>
                  <div className="tg-search-hit-count tg-tabular">
                    跨板块找到 {searchHits.length} 篇匹配文档
                  </div>
                  {searchHits.map(hit => {
                    const active =
                      activeArticle?.slug === hit.article.slug &&
                      activeSectionId === hit.section.id;
                    return (
                      <button
                        key={`${hit.section.id}/${hit.article.slug}`}
                        type="button"
                        className={`tg-doc-btn tg-doc-hit${active ? ' is-active' : ''}`}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => selectArticle(hit.section.id, hit.article.slug)}
                      >
                        <span className="tg-doc-hit-title">
                          <HighlightedText text={hit.article.title} query={committedQuery}/>
                        </span>
                        <span className="tg-doc-hit-meta">
                          <span>{hit.section.label}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            <HighlightedText text={hit.snippet} query={committedQuery}/>
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </>
              ) : (
                <div className="tg-drawer-empty" role="status">
                  <p className="tg-drawer-empty-title">未找到包含“{committedQuery.trim()}”的文档</p>
                  <p className="tg-drawer-empty-desc">
                    可换用业务关键词（如 MOQ、破冰、WhatsApp），或清空搜索查看全部篇目。
                  </p>
                  <div className="tg-drawer-empty-actions">
                    <Btn onClick={resetSearch}>清空搜索词</Btn>
                    <Btn quiet onClick={() => applyQuickQuery('MOQ')}>试搜“MOQ”</Btn>
                    <Btn quiet onClick={() => applyQuickQuery('破冰')}>试搜“破冰”</Btn>
                  </div>
                </div>
              )
            ) : (
              drawerGroups.map(group => (
                <div key={group.id} className="tg-drawer-group">
                  <div className="tg-group-title">
                    <span>{group.label}</span>
                    <span className="tg-tabular">{group.items.length} 篇</span>
                  </div>
                  <div className="tg-group-items">
                    {group.items.map(article => {
                      const active =
                        activeSectionId === article.section &&
                        activeArticle?.slug === article.slug;
                      const docScriptCount =
                        scriptCountByArticleKey.get(`${article.section}/${article.slug}`) ?? 0;
                      return (
                        <button
                          key={`${article.section}/${article.slug}`}
                          type="button"
                          className={`tg-doc-btn${active ? ' is-active' : ''}`}
                          aria-current={active ? 'page' : undefined}
                          data-tg-doc-slug={article.slug}
                          onClick={() => selectArticle(article.section, article.slug)}
                        >
                          {article.navIndex && (
                            <span className="tg-doc-idx tg-tabular">{article.navIndex}</span>
                          )}
                          <span className="tg-doc-btn-main">
                            <span className="tg-doc-btn-title">
                              {article.shortTitle ?? article.title}
                            </span>
                            <span className="tg-doc-btn-sub tg-tabular">
                              {article.readMinutes} 分钟
                              {docScriptCount > 0 ? ` · ${docScriptCount} 话术` : ''}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>
        </aside>

        <div ref={readerScrollRef} className="tg-reader-scroll">
          {isUpcoming ? (
            <section className="tg-empty-panel" aria-label={`${section.label}待补充规划`}>
              <div className="tg-empty-ic" aria-hidden="true">
                <Compass size={18}/>
              </div>
              <h2>「{section.label}」板块内容整理中</h2>
              <p>{section.description} 本板块静态文档正在校对排版，即将随版本内置上线。</p>
              <div className="tg-empty-actions">
                <Btn onClick={() => selectSection('sales')}>先看已上线的「外贸销售」实战手册</Btn>
              </div>
            </section>
          ) : activeArticle && parsedDoc ? (
            <article className="tg-article">
              <div className="tg-prose-wrap">
                <header className="tg-art-head">
                  <h1>{activeArticle.title}</h1>
                  <div className="tg-art-meta-row tg-tabular">
                    <span className="tg-meta-chip is-section">{section.label}</span>
                    <span className="tg-meta-chip">{tradeGuideSourceLabel(activeArticle.source)}</span>
                    <span>约 {activeArticle.readMinutes} 分钟</span>
                    {scriptCount > 0 && <span>含 {scriptCount} 段可复制话术</span>}
                    <span>{activeArticle.updatedAt}</span>
                  </div>
                </header>
              </div>

              <TradeGuideReader
                doc={parsedDoc}
                article={activeArticle}
                contentFile={activeArticle.contentFile}
                scriptOnly={scriptOnly}
                scriptScope={scriptScope}
                onScriptScopeChange={setScriptScope}
                selectedChip={scriptChip}
                onSelectedChipChange={setScriptChip}
                salesScripts={isSalesSection ? salesScriptCatalog : undefined}
                scriptCountBySlug={isSalesSection ? salesScriptCountBySlug : undefined}
                showSopRoadmap={showSopRoadmap}
                activeSlug={activeArticle.slug}
                onOpenAllScripts={isSalesSection ? openAllSalesScripts : undefined}
                onExitScriptOnly={() => setScriptOnly(false)}
              />

              {!scriptOnly && (adjacent.prev || adjacent.next) && (
                <div className="tg-prose-wrap">
                  <nav className="tg-pager" aria-label="顺序学习导航">
                    {adjacent.prev ? (
                      <Link
                        to={tradeGuidePath(adjacent.prev.section, adjacent.prev.slug)}
                        className="tg-page-btn"
                        data-tg-pager="prev"
                      >
                        <span className="tg-page-dir">
                          <ArrowLeft size={13} aria-hidden="true"/>
                          <span>上一篇</span>
                        </span>
                        <strong className="tg-page-title">
                          {adjacent.prev.shortTitle ?? adjacent.prev.title}
                        </strong>
                      </Link>
                    ) : (
                      <div aria-hidden="true"/>
                    )}

                    {adjacent.next ? (
                      <Link
                        to={tradeGuidePath(adjacent.next.section, adjacent.next.slug)}
                        className="tg-page-btn is-next"
                        data-tg-pager="next"
                      >
                        <span className="tg-page-dir">
                          <span>下一篇</span>
                          <ArrowRight size={13} aria-hidden="true"/>
                        </span>
                        <strong className="tg-page-title">
                          {adjacent.next.shortTitle ?? adjacent.next.title}
                        </strong>
                      </Link>
                    ) : (
                      <div aria-hidden="true"/>
                    )}
                  </nav>
                </div>
              )}
            </article>
          ) : null}
        </div>

        {showTocControls && parsedDoc && (
          <nav
            ref={tocRegionRef}
            className={`tg-progress-toc${tocPinned ? ' is-pinned' : ''}`}
            aria-label="本页大纲"
            data-tg-progress-toc="true"
          >
            <button
              type="button"
              className="tg-ticks"
              aria-label="展开本页大纲"
              aria-expanded={tocPinned}
              onClick={() => setTocPinned(prev => !prev)}
            >
              {parsedDoc.toc.map(item => (
                <span
                  key={item.id}
                  className={`tg-tick${item.level === 3 ? ' is-h3' : ' is-h2'}${activeTocId === item.id ? ' is-active' : ''}`}
                />
              ))}
            </button>

            <div
              id="tg-toc-popover"
              className="tg-toc-popover"
              role={tocPinned ? 'dialog' : undefined}
              aria-label="本页大纲"
            >
              <div className="tg-toc-pop-head">
                <span>
                  本页大纲 · <span className="tg-tabular">{parsedDoc.toc.length}</span> 节
                </span>
                {tocPinned && (
                  <IconBtn label="关闭大纲" compact onClick={() => closeToc(true)}>
                    <X size={13} aria-hidden="true"/>
                  </IconBtn>
                )}
              </div>
              <TocLinkList items={parsedDoc.toc} activeId={activeTocId} onSelect={scrollToHeading}/>
            </div>
          </nav>
        )}
      </div>
    </div>
  );
}
