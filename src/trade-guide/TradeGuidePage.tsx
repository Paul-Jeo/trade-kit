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
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import {
  LinearChevronDownIcon,
  LinearChevronLeftIcon,
  LinearChevronRightIcon,
  LinearCompassIcon,
} from '../shared/LinearIcons';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {useRegisterBotContext} from '../shared/shell-chrome';
import {Btn, IconBtn} from '../shared/ui';
import {getTradeGuideMarkdown} from './content-bundle';
import {
  TRADE_GUIDE_ARTICLES,
  TRADE_GUIDE_SECTIONS,
  getAdjacentTradeGuideArticles,
  getArticlesBySection,
  getGroupedTradeGuideArticles,
  readLastTradeGuideArticle,
  resolveTradeGuideRoute,
  saveLastTradeGuideArticle,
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
  type ParsedMarkdownDoc,
} from './markdown';
import {TradeGuideReader} from './TradeGuideReader';

const NARROW_DIR_MEDIA_QUERY = '(max-width: 1024px)';

function readIsNarrowDir(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(NARROW_DIR_MEDIA_QUERY).matches
    : false;
}

function useIsNarrowDir(): boolean {
  const [narrow, setNarrow] = useState(readIsNarrowDir);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(NARROW_DIR_MEDIA_QUERY);
    const sync = () => setNarrow(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  return narrow;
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
            className={`tg-toc-link is-h${item.level}${activeId === item.id ? ' is-active' : ''}`}
            aria-current={activeId === item.id ? 'location' : undefined}
            onClick={() => onSelect(item.id)}
          >
            <span className="tg-heading-num">{item.number}</span> {item.text}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function TradeGuidePage() {
  const params = useParams<{section?: string; slug?: string}>();
  const navigate = useNavigate();

  const routeState = useMemo(() => {
    const remembered = !params.section && !params.slug ? readLastTradeGuideArticle() : null;
    return resolveTradeGuideRoute(params.section, params.slug, remembered);
  }, [params.section, params.slug]);

  const {
    sectionId: activeSectionId,
    section,
    article: activeArticle,
    canonicalPath,
    needsRedirect,
  } = routeState;

  useEffect(() => {
    if (needsRedirect) {
      navigate(canonicalPath, {replace: true});
    }
  }, [needsRedirect, canonicalPath, navigate]);

  useEffect(() => {
    if (!needsRedirect && activeArticle) {
      saveLastTradeGuideArticle(activeSectionId, activeArticle.slug);
    }
  }, [needsRedirect, activeSectionId, activeArticle]);

  const [reloadTick, setReloadTick] = useState(0);
  const {parsedDoc, loadError} = useMemo<{parsedDoc: ParsedMarkdownDoc | null; loadError: boolean}>(() => {
    if (!activeArticle) return {parsedDoc: null, loadError: false};
    try {
      const raw = getTradeGuideMarkdown(activeArticle.contentFile);
      if (!raw.trim()) return {parsedDoc: null, loadError: true};
      return {parsedDoc: parseTradeGuideMarkdown(raw), loadError: false};
    } catch {
      return {parsedDoc: null, loadError: true};
    }
  }, [activeArticle, reloadTick]);

  const searchIndex = useMemo(
    () => buildTradeGuideSearchIndex(TRADE_GUIDE_SECTIONS, TRADE_GUIDE_ARTICLES, getTradeGuideMarkdown),
    [],
  );

  const sectionTree = useMemo(
    () =>
      TRADE_GUIDE_SECTIONS.map(sec => {
        const groups = getGroupedTradeGuideArticles(sec.id);
        const total = groups.reduce((sum, g) => sum + g.items.length, 0);
        const showSubgroups = groups.some(g => g.items.some(item => Boolean(item.group)));
        return {section: sec, groups, total, showSubgroups};
      }),
    [],
  );

  const adjacent = useMemo(
    () => getAdjacentTradeGuideArticles(activeSectionId, activeArticle?.slug),
    [activeSectionId, activeArticle?.slug],
  );

  const isNarrowDir = useIsNarrowDir();
  const [desktopDirOpen, setDesktopDirOpen] = useState(true);
  const [narrowDrawerOpen, setNarrowDrawerOpen] = useState(false);
  const [expandedSections, setExpandedSections] = useState<Record<TradeGuideSectionId, boolean>>(() => ({
    intro: true,
    workflow: activeSectionId === 'workflow',
    marketing: activeSectionId === 'marketing',
    sales: true,
  }));

  // IME-safe search state: draftQuery mirrors input value immediately; committedQuery updates outside composition.
  const [draftQuery, setDraftQuery] = useState('');
  const [committedQuery, setCommittedQuery] = useState('');
  const composingRef = useRef(false);

  const [scriptOnly, setScriptOnly] = useState(false);
  const [activeTocId, setActiveTocId] = useState('');
  const [tocPinned, setTocPinned] = useState(false);

  const readerScrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const dirTriggerRef = useRef<HTMLButtonElement>(null);
  const dirCollapseBtnRef = useRef<HTMLButtonElement>(null);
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

  // Keep the active section expanded in the tree when navigating between sections.
  useEffect(() => {
    setExpandedSections(prev => (prev[activeSectionId] ? prev : {...prev, [activeSectionId]: true}));
  }, [activeSectionId]);

  // Close narrow drawer if viewport widens past 1024px.
  useEffect(() => {
    if (!isNarrowDir) setNarrowDrawerOpen(false);
  }, [isNarrowDir]);

  // Reset article-local UI state when switching section or article.
  useEffect(() => {
    setScriptOnly(false);
    setNarrowDrawerOpen(false);
    setTocPinned(false);
    setActiveTocId(parsedDoc?.toc[0]?.id ?? '');
    if (readerScrollRef.current) readerScrollRef.current.scrollTop = 0;
  }, [activeSectionId, activeArticle?.slug, parsedDoc]);

  const closeNarrowDrawer = useCallback((restoreFocus = true) => {
    setNarrowDrawerOpen(false);
    if (restoreFocus) {
      requestAnimationFrame(() => dirTriggerRef.current?.focus({preventScroll: true}));
    }
  }, []);

  const collapseDesktopDir = useCallback(() => {
    setDesktopDirOpen(false);
    requestAnimationFrame(() => dirTriggerRef.current?.focus({preventScroll: true}));
  }, []);

  const expandDesktopDir = useCallback(() => {
    setDesktopDirOpen(true);
    requestAnimationFrame(() => dirCollapseBtnRef.current?.focus({preventScroll: true}));
  }, []);

  const closeToc = useCallback((restoreFocus = true) => {
    setTocPinned(false);
    if (restoreFocus) {
      requestAnimationFrame(() => tocTriggerRef.current?.focus({preventScroll: true}));
    }
  }, []);

  // Keyboard shortcuts: Ctrl/Cmd+K ensures directory is visible & focuses search; Escape closes narrow drawer or pinned TOC.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setTocPinned(false);
        if (isNarrowDir) setNarrowDrawerOpen(true);
        else setDesktopDirOpen(true);
        requestAnimationFrame(() => {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        });
        return;
      }
      if (event.key === 'Escape' && !document.querySelector('[data-tg-lightbox="true"]')) {
        if (isNarrowDir && narrowDrawerOpen) {
          event.preventDefault();
          closeNarrowDrawer(true);
        } else if (tocPinned) {
          event.preventDefault();
          closeToc(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isNarrowDir, narrowDrawerOpen, tocPinned, closeNarrowDrawer, closeToc]);

  useEffect(() => {
    if (!isNarrowDir || !narrowDrawerOpen) return;
    requestAnimationFrame(() => searchInputRef.current?.focus({preventScroll: true}));
  }, [isNarrowDir, narrowDrawerOpen]);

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
  const showTocControls = Boolean(parsedDoc && parsedDoc.toc.length > 0 && !isUpcoming && !loadError && !scriptOnly);
  const showScriptButton = Boolean(activeArticle && !loadError && scriptCount > 0 && !isUpcoming);
  const showSopRoadmap = activeSectionId === 'sales' && activeArticle?.slug === 'chat-sop-overview';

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
      if (isNarrowDir) setNarrowDrawerOpen(false);
      navigate(tradeGuidePath(targetSection, slug));
    },
    [isNarrowDir, navigate],
  );

  const selectSection = useCallback(
    (targetSection: TradeGuideSectionId) => {
      if (isNarrowDir) setNarrowDrawerOpen(false);
      resetSearch();
      const first = getArticlesBySection(targetSection)[0];
      navigate(tradeGuidePath(targetSection, first?.slug));
    },
    [isNarrowDir, navigate, resetSearch],
  );

  const toggleSection = useCallback((targetSection: TradeGuideSectionId) => {
    setExpandedSections(prev => ({...prev, [targetSection]: !prev[targetSection]}));
  }, []);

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

  const dirHidden = isNarrowDir ? !narrowDrawerOpen : !desktopDirOpen;
  const showTopbarDirBtn = isNarrowDir || !desktopDirOpen;

  return (
    <div className="tg-workbench" data-tg-section={activeSectionId}>
      {isNarrowDir && narrowDrawerOpen && (
        <div
          className="tg-drawer-backdrop"
          aria-hidden="true"
          onClick={() => closeNarrowDrawer(true)}
        />
      )}

      <aside
        id="tg-directory-drawer"
        className={[
          'tg-dir',
          isNarrowDir ? 'is-drawer' : '',
          isNarrowDir && narrowDrawerOpen ? 'is-open' : '',
          !isNarrowDir && !desktopDirOpen ? 'is-hidden' : '',
        ].filter(Boolean).join(' ')}
        role={isNarrowDir ? 'dialog' : undefined}
        aria-label="外贸知识库目录"
        aria-hidden={dirHidden}
        inert={dirHidden ? true : undefined}
        data-tg-directory="true"
      >
        <div className="tg-dir-head">
          <div className="tg-dir-title">
            <LinearCompassIcon size={16}/>
            <span>外贸知识库</span>
            <span className="tg-dir-count tg-tabular">{TRADE_GUIDE_ARTICLES.length} 篇</span>
          </div>
          <button
            ref={dirCollapseBtnRef}
            type="button"
            className="tg-dir-collapse-btn"
            data-tg-dir-collapse="true"
            aria-label={isNarrowDir ? '关闭目录' : '收起目录栏'}
            title={isNarrowDir ? '关闭目录' : '收起目录栏'}
            onClick={() => {
              if (isNarrowDir) closeNarrowDrawer(true);
              else collapseDesktopDir();
            }}
          >
            {isNarrowDir ? <X size={14} aria-hidden="true"/> : <LinearChevronLeftIcon size={14}/>}
          </button>
        </div>

        <div className="tg-dir-search">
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
                  e.stopPropagation();
                  resetSearch();
                }
              }}
              placeholder="搜索文章标题或关键词…"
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

        <div className="tg-dir-scroll" data-tg-drawer-list="true">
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
            sectionTree.map(({section: sec, groups, total, showSubgroups}) => {
              const open = Boolean(expandedSections[sec.id]);
              const isCurrent = activeSectionId === sec.id;
              return (
                <div key={sec.id} className="tg-sec" data-tg-tree-section={sec.id}>
                  <button
                    type="button"
                    className={`tg-sec-btn${isCurrent ? ' is-cur' : ''}`}
                    aria-expanded={open}
                    onClick={() => toggleSection(sec.id)}
                  >
                    <span className="tg-sec-caret" aria-hidden="true">
                      {open ? <LinearChevronDownIcon size={12}/> : <LinearChevronRightIcon size={12}/>}
                    </span>
                    <span className="tg-sec-label">{sec.label}</span>
                    <span className="tg-sec-count tg-tabular">{total}</span>
                  </button>

                  {open && (
                    <div className="tg-sec-children">
                      {groups.map(group => (
                        <div key={group.id} className="tg-sec-group">
                          {showSubgroups && <div className="tg-subgrp">{group.label}</div>}
                          {group.items.map(article => {
                            const active =
                              activeSectionId === article.section &&
                              activeArticle?.slug === article.slug;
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
                                <span className="tg-doc-btn-title">
                                  {article.shortTitle ?? article.title}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </aside>

      <div className="tg-main">
        <header className="tg-topbar">
          <div className="tg-topbar-left">
            {showTopbarDirBtn && (
              <button
                ref={dirTriggerRef}
                type="button"
                data-tg-dropdown-trigger="docs"
                className={`tg-btn${isNarrowDir && narrowDrawerOpen ? ' is-active' : ''}`}
                aria-expanded={isNarrowDir ? narrowDrawerOpen : desktopDirOpen}
                aria-controls="tg-directory-drawer"
                onClick={() => {
                  setTocPinned(false);
                  if (isNarrowDir) setNarrowDrawerOpen(prev => !prev);
                  else expandDesktopDir();
                }}
              >
                <List size={14} aria-hidden="true"/>
                <span>目录</span>
              </button>
            )}

            <div className="tg-crumbs">
              <LinearCompassIcon size={16} className="tg-topbar-icon"/>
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
                  setScriptOnly(prev => !prev);
                  setTocPinned(false);
                }}
              >
                <Quotes size={14} aria-hidden="true"/>
                <span>仅看话术</span>
                <span className="tg-btn-count tg-tabular">{scriptCount}</span>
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
                  if (isNarrowDir) setNarrowDrawerOpen(false);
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

        <div className="tg-reader-stage">
          <div ref={readerScrollRef} className="tg-reader-scroll">
            <article className="tg-article tg-page-sheet" data-tg-page-sheet="true">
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
              ) : loadError ? (
                <section className="tg-err-panel" role="alert">
                  <div className="tg-err-ic" aria-hidden="true">
                    <WarningCircle size={20}/>
                  </div>
                  <h2>文章加载失败</h2>
                  <p>本地内容包暂时不可用，请重新加载。</p>
                  <div className="tg-empty-actions">
                    <Btn onClick={() => setReloadTick(t => t + 1)}>重试加载</Btn>
                  </div>
                </section>
              ) : activeArticle && parsedDoc ? (
                <>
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
                    contentFile={activeArticle.contentFile}
                    scriptOnly={scriptOnly}
                    showSopRoadmap={showSopRoadmap}
                    activeSlug={activeArticle.slug}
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
                </>
              ) : null}
            </article>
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
                    className={`tg-tick is-h${item.level}${activeTocId === item.id ? ' is-active' : ''}`}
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
    </div>
  );
}
