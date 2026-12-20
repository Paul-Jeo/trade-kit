import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {Link} from 'react-router-dom';
import {
  ArrowSquareOut,
  ArrowsClockwise,
  ArrowUp,
  CaretDown,
  CaretUp,
  ChatCircleText,
  Check,
  Clock,
  Desktop,
  DotsThree,
  FileText,
  Folder,
  GearSix,
  House,
  List,
  MagnifyingGlass,
  NotePencil,
  Paperclip,
  Pause,
  Play,
  Plus,
  SlidersHorizontal,
  Stop,
  Trash,
  UploadSimple,
  UserSwitch,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import {
  buildAutomationResultsPreamble,
  rankBotAutomations,
  type BotAutomation,
  type BotAutomationResultNote,
  type BotAvatarKey,
  type BotChatMessage,
  type BotChatThread,
  type BotMeResponse,
  type BotOrderPrefillProposal,
  type BotPolicy,
  type BotProfile,
  BOT_REVIEW_PAGE_LIMIT,
  type BotReviewItem,
  type BotReviewResponse,
  type BotSilentFollowupHint,
  type BotSilentFollowupsResponse,
} from '../bot-types';
import {
  BOT_PROVIDER_IDS,
  type BotChatAttachmentInput,
  type BotEffortLevel,
  type BotPermissionMode,
  type BotProviderId,
} from '../bot-desktop-bridge';
import {
  DEFAULT_PROVIDER_MODELS,
  EFFORT_ZH_LABELS,
  PERMISSION_MODE_META,
  PROVIDER_META,
  estimateChatContextUsage,
  findProviderModel,
  formatContextTokensShort,
  resolveSwitchedEffort,
  type BotContextUsageSummary,
} from '../bot-models';
import {CRM_STAGE_LABELS} from '../crm-domain';
import {useSession} from '../shared/Accounts';
import {
  LEGACY_SHELL_UNAVAILABLE_MESSAGE,
  botDesktopClient,
  resolveBotSurfaceMode,
} from '../shared/bot-desktop-client';
import {
  BOTS_INVALIDATE_EVENT,
  BOTS_SESSION_RESET_EVENTS,
  appendBotChatMessage,
  botsSummaryStore,
  createBotAutomation,
  createBotChat,
  createBotProfile,
  createBotRun,
  deleteBotAutomation,
  deleteBotChat,
  deleteBotProfile,
  dispatchBotsInvalidate,
  fetchBotChatMessages,
  fetchBotMe,
  fetchBotPrefills,
  fetchBotReview,
  fetchBotSilentFollowups,
  fetchBotWorkspace,
  generateBotOperationId,
  markBotAutomationResultsRead,
  updateBotAutomation,
  updateBotChat,
  updateBotProfile,
  type BotProfileUpdatePatch,
} from '../shared/bots-client';
import type {CrmClientActionRequest, CrmSnapshot} from '../shared/crm-client';
import {useCrmStore} from '../shared/crm-store';
import {useStore} from '../shared/store-context';
import {Modal} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {
  buildBotPriorMessages,
  extractProfileHintEntries,
  formatRelativeBotTime,
  formatShanghaiClockTime,
  providerSupportsHostMcp,
  resolveActiveDrawerForLayout,
  resolveBotsLayoutMode,
  type BotsDrawerSide,
  type BotsLayoutMode,
} from './bots-layout';
import {
  BOT_AVATAR_OPTIONS,
  BotAvatarIcon,
  BotSettingsView,
  PermissionModeIcon,
} from './BotSettingsView';
import {formatPrefillRemainingTtl, resolveExistingPrefillOrderId} from './order-prefill-builder';
import {ProviderBrandIcon} from './ProviderAccountsSettings';

const RING_SIZE = 16;
const RING_STROKE = 2;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const HOVER_OPEN_DELAY_MS = 150;
const HOVER_CLOSE_DELAY_MS = 100;
const MAX_CHAT_ATTACHMENTS = 6;
const MAX_TEXT_ATTACHMENT_CHARS = 16_384;

type BotsWorkspaceCache = {
  userKey: string;
  bots: BotProfile[];
  chats: BotChatThread[];
  automations: BotAutomation[];
  activeBotId: string | null;
  activeChatId: string | null;
  messagesByChat: Record<string, BotChatMessage[]>;
  me: BotMeResponse | null;
  review: BotReviewResponse | null;
  prefills: BotOrderPrefillProposal[];
  silentFollowups: BotSilentFollowupsResponse | null;
  handled: ReadonlySet<string>;
};

let botsWorkspaceCache: BotsWorkspaceCache | null = null;
let sessionGeneration = 0;
if (typeof window !== 'undefined') {
  for (const event of BOTS_SESSION_RESET_EVENTS) {
    window.addEventListener(event, () => {
      botsWorkspaceCache = null;
      sessionGeneration++;
    });
  }
}

function reviewKey(item: BotReviewItem) {
  return JSON.stringify([item.id, item.customerId, item.bindingEpoch, item.evidenceVersion]);
}

async function pendingReview(handled: ReadonlySet<string>, signal?: AbortSignal) {
  let page = await fetchBotReview({}, signal);
  const items: BotReviewItem[] = [];
  let hidden = 0;
  for (;;) {
    for (const item of page.items) {
      if (handled.has(reviewKey(item))) hidden++;
      else items.push(item);
    }
    // One CRM transaction accepts at most 100 commands. Never adopt a card that is not shown.
    if (!page.nextCursor || items.length >= 100) break;
    page = await fetchBotReview({cursor: page.nextCursor, limit: Math.min(100 - items.length, BOT_REVIEW_PAGE_LIMIT)}, signal);
  }
  return {...page, items, pendingCount: Math.max(0, page.pendingCount - hidden)};
}

function reviewActions(items: BotReviewItem[], status: 'accepted' | 'rejected', snapshot: CrmSnapshot) {
  const profiles: Record<string, number> = {};
  const opportunities: Record<string, number> = {};
  const commands: CrmClientActionRequest['commands'] = [];
  const staged = new Set<string>();
  const filled = new Set<string>();
  for (const item of items) {
    const {customerId, tagSuggestion, stageHint, followupDraft} = item;
    const profile = snapshot.profiles.find(p => p.customerId === customerId && !p.disabled);
    if (!profile) throw new Error('客户已变更，请刷新后重试。');
    profiles[customerId] = profile.version;
    if (tagSuggestion) {
      commands.push({kind: 'decide_suggestion', id: tagSuggestion.id, evidenceVersion: tagSuggestion.evidenceVersion, status});
    } else if (status === 'rejected') {
      continue;
    } else if (stageHint) {
      if (staged.has(customerId)) throw new Error('同一客户有多个阶段建议，请逐条确认。');
      staged.add(customerId);
      const cards = snapshot.opportunities.filter(o => o.customerId === customerId);
      const open = cards.filter(o => o.status === 'open');
      const card = open.find(o => o.isPrimary) ?? (open.length === 1 ? open[0] : null);
      if (!card && cards.length) throw new Error('未找到唯一的进行中商机，请在客户详情中确认。');
      if (card) opportunities[card.id] = card.version;
      commands.push({kind: 'save_opportunity', opportunity: card ? {...card, stage: stageHint} : {
        id: generateBotOperationId('opp'), customerId, title: profile.name || '客户询盘', stage: stageHint,
        isPrimary: true, status: 'open', historicalWon: false, lossReasonTagIds: [], linkedOrderIds: [], version: 0,
      }});
    } else if (followupDraft) {
      if (!followupDraft.evidenceRefs.length) throw new Error('缺少跟进依据，请在客户详情中核对。');
      commands.push({kind: 'record_event', event: {
        id: 'bot-followup:' + item.id, customerId, kind: 'followup', occurredAt: item.createdAt,
        summary: followupDraft.summary, detail: followupDraft.detail, channel: item.platform,
        visibility: 'account_scoped', evidenceRefs: followupDraft.evidenceRefs,
      }});
    } else if (item.profileHints) {
      const patch: NonNullable<BotReviewItem['profileHints']> = {};
      for (const {key, value} of extractProfileHintEntries(item.profileHints)) {
        const field = customerId + ':' + key;
        if (!profile[key]?.trim() && !filled.has(field)) {
          patch[key] = value;
          filled.add(field);
        }
      }
      if (Object.keys(patch).length) commands.push({kind: 'update_profile', customerId, patch});
    } else throw new Error('建议已变化，请刷新后重试。');
  }
  return {opId: generateBotOperationId('bots-review'), expectedVersions: {profiles, opportunities}, commands};
}

function WorkspaceSkeleton() {
  return (
    <div className="bots-workspace-skeleton" role="status" aria-label="正在读取工作台">
      <span/><span/><span/>
    </div>
  );
}

function threadChatUrl(platform: string, threadId: string): string {
  return `/chat?platform=${encodeURIComponent(platform)}&thread=${encodeURIComponent(threadId)}`;
}

function customerDetailUrl(customerId: string): string {
  return `/customers?customer=${encodeURIComponent(customerId)}`;
}

function formatFileSizeShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
}

async function readBrowserFileAttachment(file: File): Promise<BotChatAttachmentInput> {
  if (file.size > 4 * 1024 * 1024) throw new Error('每个附件不能超过 4 MB。');
  const mimeType = file.type || 'application/octet-stream';
  const image = /^image\/(png|jpeg|webp)$/i.test(mimeType);
  if (!image && !mimeType.startsWith('text/') &&
    !/\.(txt|md|csv|json|xml|ya?ml|log|ts|tsx|js|jsx|py|sql)$/i.test(file.name)) {
    throw new Error('仅支持 PNG、JPG、WebP 和文本文档。');
  }
  const content = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reader.onabort = () => reject(new Error('附件读取失败，请重新选择。'));
    if (image) reader.readAsDataURL(file);
    else reader.readAsText(file.slice(0, MAX_TEXT_ATTACHMENT_CHARS * 4));
  });
  return {
    name: file.name || 'clipboard-image.png', mimeType, size: file.size,
    ...(image ? {dataUrl: content} : {textExcerpt: content.slice(0, MAX_TEXT_ATTACHMENT_CHARS)}),
  };
}

function automationOutcomeLabel(outcome: BotAutomationResultNote['outcome']): string {
  if (outcome === 'running') return '运行中';
  if (outcome === 'finished') return '已完成';
  if (outcome === 'skipped') return '已跳过';
  return '未能完成';
}

function automationTriggerLabel(trigger: BotAutomationResultNote['trigger']): string {
  if (trigger === 'schedule') return '按计划';
  if (trigger === 'event') return '事件触发';
  return '手动运行';
}

function ContextUsageRing({usage}: {usage: BotContextUsageSummary}) {
  const [open, setOpen] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const clearTimer = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  useEffect(() => () => clearTimer(), []);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const scheduleHover = (next: boolean) => {
    clearTimer();
    timerRef.current = setTimeout(() => setOpen(next), next ? HOVER_OPEN_DELAY_MS : HOVER_CLOSE_DELAY_MS);
  };

  const filled = Math.max(0, Math.min(100, usage.percentage));
  const usedLabel = formatContextTokensShort(usage.usedTokens);
  const windowLabel = formatContextTokensShort(usage.contextWindow);
  const pctLabel = `${usage.percentage.toFixed(1).replace(/\.0$/, '')}%`;

  return (
    <div
      ref={wrapRef}
      className="bots-context-ring-wrap"
      onPointerEnter={e => {
        if (e.pointerType === 'mouse') scheduleHover(true);
      }}
      onPointerLeave={e => {
        if (e.pointerType === 'mouse') scheduleHover(false);
      }}
    >
      <button
        type="button"
        className={`bots-context-ring-btn${usage.critical ? ' is-critical' : ''}`}
        aria-label={`上下文 ${usedLabel} / ${windowLabel} (${pctLabel})`}
        aria-expanded={open}
        onMouseDown={e => e.preventDefault()}
        onClick={e => {
          e.preventDefault();
          clearTimer();
          setOpen(true);
        }}
      >
        <svg
          width={RING_SIZE}
          height={RING_SIZE}
          viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
          aria-hidden="true"
          className="bots-context-ring-svg"
        >
          <circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke="currentColor"
            strokeWidth={RING_STROKE}
            className="bots-context-ring-track"
          />
          <circle
            cx={RING_SIZE / 2}
            cy={RING_SIZE / 2}
            r={RING_RADIUS}
            fill="none"
            stroke="currentColor"
            strokeWidth={RING_STROKE}
            strokeLinecap="round"
            strokeDasharray={RING_CIRCUMFERENCE}
            strokeDashoffset={RING_CIRCUMFERENCE * (1 - filled / 100)}
          />
        </svg>
      </button>

      {open && (
        <div className="bots-composer-popover bots-context-popover" role="dialog" aria-label="上下文用量明细">
          <div className="bots-context-head">
            <strong>上下文</strong>
            <span className="bot-tabular">
              {usedLabel} / {windowLabel} ({pctLabel})
            </span>
          </div>
          <div className="bots-context-bar" aria-hidden="true">
            <span
              className={`bots-context-bar-fill${usage.critical ? ' is-critical' : ''}`}
              style={{width: `${filled}%`}}
            />
          </div>
          <ul className="bots-context-rows">
            {usage.rows.map(row => (
              <li key={row.id}>
                <span>{row.name}</span>
                <span className="bot-tabular">{row.percentage}%</span>
              </li>
            ))}
          </ul>
          {usage.estimated && (
            <p className="bots-context-note">按当前会话内容与草稿实时估算</p>
          )}
        </div>
      )}
    </div>
  );
}

export function BotsPage() {
  const {user, standalone} = useSession();
  return <BotsWorkspace key={user.id} userKey={user.id} standalone={Boolean(standalone)}/>;
}

function BotsWorkspace({userKey, standalone = false}: {userKey: string; standalone?: boolean}) {
  const [generation] = useState(() => sessionGeneration);
  const [cached] = useState(() => botsWorkspaceCache?.userKey === userKey ? botsWorkspaceCache : null);
  const [handled, setHandled] = useState<ReadonlySet<string>>(() => cached?.handled ?? new Set());
  const {data: workspaceData, notify} = useStore();
  const crm = useCrmStore();
  const desktopState = useSyncExternalStore(
    botDesktopClient.subscribe,
    botDesktopClient.getSnapshot,
  );

  const containerRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const leftDrawerBtnRef = useRef<HTMLButtonElement | null>(null);
  const rightDrawerBtnRef = useRef<HTMLButtonElement | null>(null);
  const itemsSectionRef = useRef<HTMLElement | null>(null);

  const [layoutMode, setLayoutMode] = useState<BotsLayoutMode>(() =>
    typeof window !== 'undefined' ? resolveBotsLayoutMode(window.innerWidth - 224) : 'three-pane',
  );
  const [drawer, setDrawer] = useState<BotsDrawerSide>('none');
  const [rightTab, setRightTab] = useState<'home' | 'settings'>('home');

  // Workspace bots, chats & automations
  const [bots, setBots] = useState<BotProfile[]>(cached?.bots ?? []);
  const [chats, setChats] = useState<BotChatThread[]>(cached?.chats ?? []);
  const [automations, setAutomations] = useState<BotAutomation[]>(cached?.automations ?? []);
  const [activeBotId, setActiveBotId] = useState<string | null>(cached?.activeBotId ?? null);
  const [activeChatId, setActiveChatId] = useState<string | null>(cached?.activeChatId ?? null);
  const [messagesByChat, setMessagesByChat] = useState<Record<string, BotChatMessage[]>>(cached?.messagesByChat ?? {});
  const [loadingMessages, setLoadingMessages] = useState(false);

  // Business items (shown in right pane "事项" when Bot has CRM/Prefill enabled)
  const [me, setMe] = useState<BotMeResponse | null>(cached?.me ?? null);
  const [review, setReview] = useState<BotReviewResponse | null>(cached?.review ?? null);
  const [prefills, setPrefills] = useState<BotOrderPrefillProposal[]>(cached?.prefills ?? []);
  const [silentFollowups, setSilentFollowups] = useState<BotSilentFollowupsResponse | null>(cached?.silentFollowups ?? null);
  const [deciding, setDeciding] = useState(false);
  const handledRef = useRef(handled);

  // Loading & error states
  const [loading, setLoading] = useState(!cached);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');

  // Left pane search & inline rename
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [renamingBotId, setRenamingBotId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [rightMenuOpen, setRightMenuOpen] = useState(false);

  // Chat composer, attachments, popovers & streaming turn state
  const [draft, setDraft] = useState('');
  const [attachmentsByChat, setAttachmentsByChat] = useState<Record<string, BotChatAttachmentInput[]>>({});
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const readingAttachments = useRef(false);
  const [runningChatId, setRunningChatId] = useState<string | null>(null);
  const [runningRunId, setRunningRunId] = useState<string | null>(null);
  const [runningStatus, setRunningStatus] = useState('');
  const [reportedTokensByChat, setReportedTokensByChat] = useState<Record<string, number>>({});

  // Composer popovers: permission, model+thinking, footer account switcher
  const [openPopover, setOpenPopover] = useState<null | 'permission' | 'model' | 'account'>(null);
  const [modelPopoverProvider, setModelPopoverProvider] = useState<BotProviderId>('codex');
  const [modelSearch, setModelSearch] = useState('');

  // Automation running state, row overflow menu, result card disclosure & run detail modal
  const [localRunningAutoIds, setLocalRunningAutoIds] = useState<Record<string, boolean>>({});
  const [autoMenuId, setAutoMenuId] = useState<string | null>(null);
  const [expandedResultIds, setExpandedResultIds] = useState<Record<string, boolean>>({});
  const [inspectingResult, setInspectingResult] = useState<BotAutomationResultNote | null>(null);

  // Modals: New Bot & Automation editor
  const [newBotOpen, setNewBotOpen] = useState(false);
  const [newBotName, setNewBotName] = useState('');
  const [newBotDesc, setNewBotDesc] = useState('');
  const [newBotAvatar, setNewBotAvatar] = useState<BotAvatarKey>('robot');
  const [newBotSoul, setNewBotSoul] = useState('');
  const [creatingBot, setCreatingBot] = useState(false);

  const [autoModalOpen, setAutoModalOpen] = useState(false);
  const [editingAuto, setEditingAuto] = useState<BotAutomation | null>(null);
  const [autoName, setAutoName] = useState('');
  const [autoPrompt, setAutoPrompt] = useState('');
  const [autoSchedule, setAutoSchedule] = useState<'daily' | 'manual'>('manual');
  const [autoTime, setAutoTime] = useState('12:00');
  const [autoEnabled, setAutoEnabled] = useState(true);
  const [savingAuto, setSavingAuto] = useState(false);

  const [nowMs, setNowMs] = useState(() => Date.now());

  useLayoutEffect(() => {
    if (generation !== sessionGeneration) return;
    if (botsWorkspaceCache?.userKey !== userKey) botsWorkspaceCache = null;
    if (!loading && !loadError) {
      botsWorkspaceCache = {
        userKey, bots, chats, automations, activeBotId, activeChatId, messagesByChat,
        me, review, prefills, silentFollowups, handled,
      };
    }
  }, [generation, userKey, loading, loadError, bots, chats, automations, activeBotId, activeChatId,
    messagesByChat, me, review, prefills, silentFollowups, handled]);

  const surfaceMode = resolveBotSurfaceMode(desktopState);
  const desktopReady = surfaceMode === 'desktop_ready';
  const providerSummaries = desktopState.providerAccounts.providers;

  // Measure workspace width for responsive 3-pane / 2-pane / single-column
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const syncWidth = (width: number) => {
      if (!Number.isFinite(width) || width <= 0) return;
      const nextMode = resolveBotsLayoutMode(width);
      setLayoutMode(prev => (prev === nextMode ? prev : nextMode));
      setDrawer(prev => resolveActiveDrawerForLayout(nextMode, prev));
    };
    syncWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') {
      const onResize = () => syncWidth(el.clientWidth);
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (entry) syncWidth(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // Close popovers and dropdown menus on outside click / Escape
  useEffect(() => {
    if (!openPopover && !rightMenuOpen && !autoMenuId) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (openPopover && !target?.closest('[data-composer-popover-anchor]')) {
        setOpenPopover(null);
      }
      if (rightMenuOpen && !target?.closest('[data-right-menu-anchor]')) {
        setRightMenuOpen(false);
      }
      if (autoMenuId && !target?.closest('[data-auto-menu-anchor]')) {
        setAutoMenuId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenPopover(null);
        setRightMenuOpen(false);
        setAutoMenuId(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openPopover, rightMenuOpen, autoMenuId]);

  const closeDrawer = useCallback((restoreFocus = true) => {
    setDrawer(prev => {
      if (prev === 'none') return prev;
      const side = prev;
      if (restoreFocus) {
        requestAnimationFrame(() => {
          if (side === 'left') leftDrawerBtnRef.current?.focus({preventScroll: true});
          else if (side === 'right') rightDrawerBtnRef.current?.focus({preventScroll: true});
        });
      }
      return 'none';
    });
  }, []);

  useEffect(() => {
    if (drawer === 'none') return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      closeDrawer(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [drawer, closeDrawer]);

  const workspaceRequest = useRef(0);
  const loadWorkspace = useCallback(async (signal?: AbortSignal, silent = false) => {
    const requestId = ++workspaceRequest.current;
    if (!silent) {
      setLoading(true);
      setLoadError('');
    }
    try {
      const [wsRes, meRes, reviewRes, prefillsRes, silentRes] = await Promise.all([
        fetchBotWorkspace(signal),
        fetchBotMe(signal).catch(() => null),
        pendingReview(handledRef.current, signal).catch(() => null),
        fetchBotPrefills(signal).catch(() => null),
        fetchBotSilentFollowups(signal).catch(() => null),
      ]);
      if (signal?.aborted || generation !== sessionGeneration || requestId !== workspaceRequest.current) return;
      setLoadError('');
      setBots(wsRes.bots);
      setChats(wsRes.chats);
      setAutomations(wsRes.automations);
      if (meRes) {
        setMe(meRes);
        botsSummaryStore.applyFromMe(meRes);
      }
      if (reviewRes) {
        setReview(reviewRes);
        botsSummaryStore.setPendingReviewCount(reviewRes.pendingCount);
      }
      if (prefillsRes) setPrefills(prefillsRes.proposals ?? []);
      if (silentRes) setSilentFollowups(silentRes);

      setActiveBotId(prev => {
        if (prev && wsRes.bots.some(b => b.id === prev)) return prev;
        return wsRes.bots[0]?.id ?? null;
      });
    } catch (err) {
      if (signal?.aborted || requestId !== workspaceRequest.current) return;
      if (!silent || !botsWorkspaceCache) {
        setLoadError(readableError(err instanceof Error ? err.message : '', '暂时无法加载 Bots 工作台，请重试。'));
      }
    } finally {
      if (!signal?.aborted && requestId === workspaceRequest.current) setLoading(false);
    }
  }, [generation]);

  useEffect(() => {
    const controller = new AbortController();
    void loadWorkspace(controller.signal, Boolean(cached));
    if (desktopState.bridgePresent) {
      void botDesktopClient.refreshStatus();
      void botDesktopClient.getProviderAccounts();
      void botDesktopClient.getCodexAccounts();
      void botDesktopClient.listMcpServers();
      void botDesktopClient.getSchedulerStatus();
    }
    return () => controller.abort();
  }, [loadWorkspace, cached, desktopState.bridgePresent]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onInvalidate = () => {
      void loadWorkspace(undefined, true);
    };
    window.addEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
    return () => window.removeEventListener(BOTS_INVALIDATE_EVENT, onInvalidate);
  }, [loadWorkspace]);

  // Subscribe to live multi-provider chat turn status events
  useEffect(() => {
    return botDesktopClient.subscribeBotChatEvents(event => {
      if (event.kind === 'started' || event.kind === 'status') {
        setRunningRunId(event.runId);
        setRunningStatus(event.text || '正在思考…');
      }
      if (event.usage && event.usage.inputTokens > 0) {
        setReportedTokensByChat(prev => ({...prev, [event.chatId]: event.usage!.inputTokens}));
      }
    });
  }, []);

  const activeBot = useMemo(
    () => bots.find(b => b.id === activeBotId) ?? bots[0] ?? null,
    [bots, activeBotId],
  );

  const activeBotChats = useMemo(
    () => (activeBot ? chats.filter(c => c.botId === activeBot.id) : []),
    [chats, activeBot],
  );

  // Ensure activeChatId always belongs to activeBot
  useEffect(() => {
    if (!activeBot) {
      setActiveChatId(null);
      return;
    }
    if (activeChatId && activeBotChats.some(c => c.id === activeChatId)) return;
    const home = activeBotChats.find(c => c.isHome) ?? activeBotChats[0] ?? null;
    setActiveChatId(home?.id ?? null);
  }, [activeBot?.id, activeBotChats, activeChatId]);

  const activeChat = useMemo(
    () => activeBotChats.find(c => c.id === activeChatId) ?? activeBotChats[0] ?? null,
    [activeBotChats, activeChatId],
  );

  const activeHomeChat = useMemo(
    () => activeBotChats.find(c => c.isHome) ?? activeBotChats[0] ?? null,
    [activeBotChats],
  );

  const reloadChatMessages = useCallback(async (chatId: string, signal?: AbortSignal) => {
    try {
      const res = await fetchBotChatMessages(chatId, signal);
      if (signal?.aborted) return;
      setMessagesByChat(prev => ({...prev, [chatId]: res.messages}));
    } catch {
      /* ignore transient fetch errors */
    }
  }, []);

  // Load messages when switching chat threads
  useEffect(() => {
    if (!activeChat) return;
    const chatId = activeChat.id;
    const controller = new AbortController();
    setLoadingMessages(!messagesByChat[chatId]);
    void reloadChatMessages(chatId, controller.signal).finally(() => {
      if (!controller.signal.aborted) setLoadingMessages(false);
    });
    return () => controller.abort();
  }, [activeChat?.id, reloadChatMessages]);

  const pendingAttachments = activeChat ? attachmentsByChat[activeChat.id] ?? [] : [];
  const activeMessages = activeChat ? (messagesByChat[activeChat.id] ?? []) : [];

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({behavior: 'smooth', block: 'end'});
  }, [activeMessages.length, runningChatId]);

  // Active provider, model capability & effort/thinking resolution
  const activeAgent: BotProviderId = activeBot?.agent || 'codex';
  const activeProviderSummary = useMemo(
    () => providerSummaries.find(p => p.id === activeAgent) ?? null,
    [providerSummaries, activeAgent],
  );
  const activeModelCap = useMemo(
    () => findProviderModel(activeAgent, activeBot?.model, activeProviderSummary?.models),
    [activeAgent, activeBot?.model, activeProviderSummary?.models],
  );
  const activeEffort: BotEffortLevel | null = useMemo(() => {
    if (activeModelCap.thinkingMode !== 'effort') return null;
    return resolveSwitchedEffort(activeBot?.effort ?? activeBot?.reasoningEffort, activeModelCap);
  }, [activeModelCap, activeBot?.effort, activeBot?.reasoningEffort]);
  const activeThinkingEnabled: boolean =
    activeModelCap.thinkingMode === 'boolean'
      ? (activeBot?.thinkingEnabled ?? activeModelCap.defaultThinkingEnabled ?? true)
      : false;
  const activePermissionMode: BotPermissionMode = activeBot?.permissionMode ?? 'default';
  const activePermissionMeta =
    PERMISSION_MODE_META.find(p => p.value === activePermissionMode) ?? PERMISSION_MODE_META[0];

  const activeProviderAccount = useMemo(() => {
    if (activeProviderSummary) {
      return (
        activeProviderSummary.accounts.find(a => a.active) ??
        activeProviderSummary.accounts.find(a => a.id === activeProviderSummary.activeAccountId) ??
        activeProviderSummary.accounts.find(a => a.loggedIn) ??
        null
      );
    }
    if (activeAgent === 'codex') {
      const legacy = desktopState.codexAccounts.accounts.find(a => a.active && a.loggedIn)
        ?? desktopState.codexAccounts.accounts.find(a => a.loggedIn);
      if (legacy) {
        return {
          id: legacy.id,
          provider: 'codex' as const,
          kind: legacy.mode === 'system' ? ('system' as const) : ('managed_cli' as const),
          label: legacy.label,
          email: legacy.email,
          loggedIn: legacy.loggedIn,
          active: legacy.active,
          paused: false,
          priority: 0,
        };
      }
    }
    return null;
  }, [activeProviderSummary, activeAgent, desktopState.codexAccounts.accounts]);

  // Automations with live running detection + Orca ranking (failed → running → scheduled → manual → paused)
  const schedulerRunningCrm =
    me?.activeRun?.state === 'leased' ||
    me?.activeRun?.state === 'waiting_device' ||
    desktopState.scheduler.state === 'running' ||
    desktopState.scheduler.state === 'preparing' ||
    desktopState.scheduler.state === 'committing';

  const activeBotAutomations = useMemo(() => {
    if (!activeBot) return [];
    const enriched = automations
      .filter(a => a.botId === activeBot.id)
      .map(a => {
        const isRunning = Boolean(
          a.running ||
          localRunningAutoIds[a.id] ||
          (a.kind === 'crm_daily' && schedulerRunningCrm) ||
          (desktopState.scheduler.activeRunId && a.activeRunId && desktopState.scheduler.activeRunId === a.activeRunId),
        );
        return isRunning === Boolean(a.running) ? a : {...a, running: isRunning};
      });
    return rankBotAutomations(enriched);
  }, [automations, activeBot, localRunningAutoIds, schedulerRunningCrm, desktopState.scheduler.activeRunId]);

  const runningAutomation = useMemo(
    () => activeBotAutomations.find(a => a.running) ?? null,
    [activeBotAutomations],
  );

  // Light 2.5s polling while any automation or CRM run is active; refreshes Home Chat on completion
  const wasPollingRef = useRef(false);
  const anyAutoRunning = Boolean(runningAutomation || schedulerRunningCrm);
  useEffect(() => {
    if (anyAutoRunning) {
      wasPollingRef.current = true;
      const timer = setInterval(() => {
        void loadWorkspace(undefined, true);
        if (desktopState.bridgePresent) {
          void botDesktopClient.getSchedulerStatus();
        }
        if (activeHomeChat) {
          void reloadChatMessages(activeHomeChat.id);
        }
      }, 2500);
      return () => clearInterval(timer);
    }
    if (wasPollingRef.current) {
      wasPollingRef.current = false;
      void loadWorkspace(undefined, true);
      if (activeHomeChat) {
        void reloadChatMessages(activeHomeChat.id);
      }
    }
    return undefined;
  }, [anyAutoRunning, loadWorkspace, reloadChatMessages, activeHomeChat?.id, desktopState.bridgePresent]);

  // Clear local CRM running flag once server reports run finished
  useEffect(() => {
    if (!schedulerRunningCrm) {
      setLocalRunningAutoIds(prev => {
        const next = {...prev};
        let changed = false;
        for (const auto of automations) {
          if (auto.kind === 'crm_daily' && next[auto.id] && !auto.running) {
            delete next[auto.id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  }, [schedulerRunningCrm, automations]);

  // Unread automation results in current chat (for preamble & context ring)
  const unreadAutomationMessages = useMemo(
    () =>
      activeMessages.filter(
        m =>
          m.role === 'automation_result' &&
          m.automationResult &&
          m.automationResult.outcome !== 'running' &&
          !m.automationResult.readWith,
      ),
    [activeMessages],
  );

  const latestUnreadResultId = useMemo(() => {
    const running = [...activeMessages]
      .reverse()
      .find(m => m.role === 'automation_result' && m.automationResult?.outcome === 'running');
    if (running) return running.id;
    const latestUnread = unreadAutomationMessages[unreadAutomationMessages.length - 1];
    return latestUnread?.id ?? null;
  }, [activeMessages, unreadAutomationMessages]);

  const unreadPreamblePreview = useMemo(
    () =>
      buildAutomationResultsPreamble(
        unreadAutomationMessages.map(m => m.automationResult!),
        formatShanghaiClockTime,
      ),
    [unreadAutomationMessages],
  );

  // Live Context Usage Ring computation
  const contextUsage = useMemo(() => {
    const attachmentsText = pendingAttachments
      .map(a => a.textExcerpt || `[附件: ${a.name}]`)
      .join('\n');
    return estimateChatContextUsage({
      soul: activeBot?.soul,
      memory: activeBot?.memory,
      messages: activeMessages,
      unreadAutomationText: unreadPreamblePreview,
      draft,
      attachmentsText,
      reportedInputTokens: activeChat ? (reportedTokensByChat[activeChat.id] ?? null) : null,
      contextWindow: activeModelCap.contextWindow,
    });
  }, [
    activeBot?.soul,
    activeBot?.memory,
    activeMessages,
    unreadPreamblePreview,
    draft,
    pendingAttachments,
    activeChat?.id,
    reportedTokensByChat,
    activeModelCap.contextWindow,
  ]);

  const filteredBots = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return bots;
    return bots.filter(b =>
      b.name.toLowerCase().includes(q) ||
      b.description.toLowerCase().includes(q) ||
      chats.some(c => c.botId === b.id && c.title.toLowerCase().includes(q)),
    );
  }, [bots, chats, searchQuery]);

  // Pending business items for Bots with CRM / Order Prefill enabled
  const activePendingPrefills = useMemo(() => {
    if (!activeBot?.capabilities.orderPrefill) return [];
    return prefills.filter(p => {
      const existing = resolveExistingPrefillOrderId(workspaceData, p);
      if (existing) return false;
      const ttl = formatPrefillRemainingTtl(p.expiresAt, p.expired, nowMs);
      return !ttl.isExpired && (p.state === 'completed' || p.state === 'needs_review');
    });
  }, [activeBot?.capabilities.orderPrefill, prefills, workspaceData, nowMs]);

  const activePendingReviewItems = useMemo(() => {
    if (!activeBot?.capabilities.crmSync || !review) return [];
    return review.items.filter(item => !handled.has(reviewKey(item)));
  }, [activeBot?.capabilities.crmSync, review, handled]);

  const activeSilentHints = useMemo(() => {
    if (!activeBot?.capabilities.crmSync || !silentFollowups) return [];
    return silentFollowups.hints.slice(0, 5);
  }, [activeBot?.capabilities.crmSync, silentFollowups]);

  const totalItemsCount =
    activePendingPrefills.length + activePendingReviewItems.length + activeSilentHints.length;

  // ===== Actions =====

  const startRenameBot = (bot: BotProfile) => {
    setRenamingBotId(bot.id);
    setRenameDraft(bot.name);
    setRightMenuOpen(false);
  };

  const commitRenameBot = async (bot: BotProfile) => {
    const trimmed = renameDraft.trim();
    setRenamingBotId(null);
    if (!trimmed || trimmed === bot.name) return;
    try {
      const updated = await updateBotProfile(bot.id, {name: trimmed});
      setBots(prev => prev.map(b => (b.id === updated.id ? updated : b)));
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '重命名失败，请重试。'));
    }
  };

  const handleCreateBot = async () => {
    const name = newBotName.trim();
    if (!name || creatingBot) return;
    setCreatingBot(true);
    setActionError('');
    try {
      const res = await createBotProfile({
        name,
        description: newBotDesc.trim(),
        avatar: newBotAvatar,
        soul: newBotSoul.trim(),
        presetKind: 'custom',
      });
      setBots(prev => [...prev, res.bot]);
      setChats(prev => [...prev, res.homeChat]);
      setMessagesByChat(prev => ({...prev, [res.homeChat.id]: []}));
      setActiveBotId(res.bot.id);
      setActiveChatId(res.homeChat.id);
      setRightTab('home');
      setNewBotOpen(false);
      setNewBotName('');
      setNewBotDesc('');
      setNewBotAvatar('robot');
      setNewBotSoul('');
      if (layoutMode === 'single-column') closeDrawer(false);
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '创建 Bot 失败，请重试。'));
    } finally {
      setCreatingBot(false);
    }
  };

  const handleUpdateActiveBot = async (patch: BotProfileUpdatePatch) => {
    if (!activeBot) return;
    const updated = await updateBotProfile(activeBot.id, patch);
    setBots(prev => prev.map(b => (b.id === updated.id ? updated : b)));
  };

  const handleDeleteActiveBot = async () => {
    if (!activeBot) return;
    const removedId = activeBot.id;
    await deleteBotProfile(removedId);
    setBots(prev => {
      const next = prev.filter(b => b.id !== removedId);
      setActiveBotId(next[0]?.id ?? null);
      return next;
    });
    setChats(prev => prev.filter(c => c.botId !== removedId));
    setAutomations(prev => prev.filter(a => a.botId !== removedId));
    setRightTab('home');
    setRightMenuOpen(false);
  };

  const handleCreateChat = async (bot: BotProfile) => {
    setActionError('');
    try {
      const existingCount = chats.filter(c => c.botId === bot.id && !c.isHome).length;
      const created = await createBotChat(bot.id, `会话 ${existingCount + 1}`);
      setChats(prev => [...prev, created]);
      setMessagesByChat(prev => ({...prev, [created.id]: []}));
      setActiveBotId(bot.id);
      setActiveChatId(created.id);
      setRightMenuOpen(false);
      requestAnimationFrame(() => composerRef.current?.focus());
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '新建会话失败，请重试。'));
    }
  };

  const handleDeleteOrClearChat = async (chat: BotChatThread) => {
    setActionError('');
    try {
      await deleteBotChat(chat.id);
      if (chat.isHome) {
        setMessagesByChat(prev => ({...prev, [chat.id]: []}));
        setChats(prev =>
          prev.map(c =>
            c.id === chat.id
              ? {...c, codexThreadId: null, lastMessagePreview: '', lastMessageAt: null}
              : c,
          ),
        );
      } else {
        setChats(prev => prev.filter(c => c.id !== chat.id));
        setMessagesByChat(prev => {
          const next = {...prev};
          delete next[chat.id];
          return next;
        });
        if (activeChatId === chat.id) {
          const fallback = chats.find(c => c.botId === chat.botId && c.id !== chat.id);
          setActiveChatId(fallback?.id ?? null);
        }
      }
      setRightMenuOpen(false);
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '删除会话失败，请重试。'));
    }
  };

  const setPendingAttachments = (attachments: BotChatAttachmentInput[]) => {
    if (activeChat) setAttachmentsByChat(prev => ({...prev, [activeChat.id]: attachments}));
  };

  const addAttachments = async (files?: File[]) => {
    if (!activeChat || !desktopState.bridgePresent && !files) return;
    if (readingAttachments.current) {
      setActionError('正在读取附件，请稍后重试。');
      return;
    }
    readingAttachments.current = true;
    setActionError('');
    try {
      if (files && files.length > MAX_CHAT_ATTACHMENTS) throw new Error('每次最多添加 6 个附件。');
      const paths: string[] = [];
      const browserFiles: File[] = [];
      for (const file of files ?? []) {
        const path = desktopState.bridgePresent && botDesktopClient.getPathForFile(file);
        if (path) paths.push(path);
        else browserFiles.push(file);
      }
      const incoming = await Promise.all(browserFiles.map(readBrowserFileAttachment));
      if (!files || paths.length) {
        const result = files
          ? await botDesktopClient.readChatAttachments(paths)
          : await botDesktopClient.pickChatAttachments();
        if (!result.ok) {
          if (!files && result.error === LEGACY_SHELL_UNAVAILABLE_MESSAGE) fileInputRef.current?.click();
          else setActionError(result.error || '读取附件失败，请重试。');
          return;
        }
        incoming.push(...result.attachments);
      }
      const merged = [...pendingAttachments];
      for (const item of incoming) {
        if (merged.some(other => item.path && other.path ? item.path === other.path :
          item.name === other.name && item.size === other.size && item.dataUrl === other.dataUrl &&
          item.textExcerpt === other.textExcerpt)) continue;
        merged.push(item);
      }
      if (merged.length > MAX_CHAT_ATTACHMENTS) throw new Error('每条消息最多添加 6 个附件，请移除部分附件后重试。');
      const added = merged.slice(pendingAttachments.length);
      if (added.length) {
        setAttachmentsByChat(prev => ({...prev, [activeChat.id]: [...(prev[activeChat.id] ?? []), ...added]}));
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '读取附件失败，请重试。');
    } finally {
      readingAttachments.current = false;
    }
  };

  const handleAttachClick = () => {
    if (desktopState.bridgePresent) void addAttachments();
    else fileInputRef.current?.click();
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length) void addAttachments(files);
  };

  const handleComposerPaste = (e: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const images = Array.from(e.clipboardData.files).filter(file => file.type.startsWith('image/'));
    if (images.length) {
      e.preventDefault();
      void addAttachments(images);
    }
  };

  const captureFileDrag = (event: ReactDragEvent) => {
    if (!event.dataTransfer.types.includes('Files')) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  };

  const dropHandlers = {
    onDragEnter(event: ReactDragEvent) {
      if (!captureFileDrag(event) || !activeChat) return;
      if (++dragDepth.current === 1) setDragging(true);
    },
    onDragOver(event: ReactDragEvent) {
      if (captureFileDrag(event)) event.dataTransfer.dropEffect = activeChat ? 'copy' : 'none';
    },
    onDragLeave(event: ReactDragEvent) {
      if (!captureFileDrag(event)) return;
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (!dragDepth.current) setDragging(false);
    },
    onDrop(event: ReactDragEvent) {
      if (!captureFileDrag(event)) return;
      dragDepth.current = 0;
      setDragging(false);
      const files = Array.from(event.dataTransfer.files);
      if (files.length) void addAttachments(files);
    },
  };

  const runTurnInChat = async (
    bot: BotProfile,
    chat: BotChatThread,
    promptText: string,
    attachments: readonly BotChatAttachmentInput[] = [],
  ) => {
    const trimmed = promptText.trim();
    if ((!trimmed && attachments.length === 0) || runningChatId) return;
    if (bot.paused) {
      setActionError(`「${bot.name}」当前已暂停，请在右侧设置中开启后再发消息。`);
      return;
    }
    setActionError('');

    const contentToSave =
      trimmed || `（已发送 ${attachments.length} 份附件：${attachments.map(a => a.name).join('、')}）`;

    // Collect unread automation results in this chat BEFORE sending
    const chatMsgs = messagesByChat[chat.id] ?? [];
    const unreadMsgs = chatMsgs.filter(
      m =>
        m.role === 'automation_result' &&
        m.automationResult &&
        m.automationResult.outcome !== 'running' &&
        !m.automationResult.readWith,
    );
    const unreadPreamble = buildAutomationResultsPreamble(
      unreadMsgs.map(m => m.automationResult!),
      formatShanghaiClockTime,
    );

    // 1. Persist user message immediately
    let currentChat = chat;
    let userMsgId = '';
    try {
      const savedUser = await appendBotChatMessage(chat.id, {
        role: 'user',
        content: contentToSave,
        status: 'done',
        ...(attachments.length > 0
          ? {
              attachments: attachments.map(a => ({
                name: a.name,
                mimeType: a.mimeType,
                size: a.size,
              })),
            }
          : {}),
      });
      currentChat = savedUser.chat;
      userMsgId = savedUser.message.id;
      setChats(prev => prev.map(c => (c.id === currentChat.id ? currentChat : c)));
      setMessagesByChat(prev => ({
        ...prev,
        [chat.id]: [...(prev[chat.id] ?? []), savedUser.message],
      }));
      if (!chat.isHome && /^会话\s+\d+$|^新会话$/.test(chat.title)) {
        const autoTitle = contentToSave.replace(/\s+/g, ' ').slice(0, 24);
        if (autoTitle) {
          void updateBotChat(chat.id, {title: autoTitle})
            .then(renamed => setChats(prev => prev.map(c => (c.id === renamed.id ? renamed : c))))
            .catch(() => {});
        }
      }
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '发送消息失败，请重试。'));
      return;
    }

    // Mark unread automation results as read with this user message (optimistic + server persist)
    if (unreadMsgs.length > 0 && userMsgId) {
      const unreadIds = unreadMsgs.map(m => m.id);
      const unreadSet = new Set(unreadIds);
      setMessagesByChat(prev => ({
        ...prev,
        [chat.id]: (prev[chat.id] ?? []).map(m =>
          unreadSet.has(m.id) && m.automationResult
            ? {...m, automationResult: {...m.automationResult, readWith: userMsgId}}
            : m,
        ),
      }));
      void markBotAutomationResultsRead(chat.id, unreadIds, userMsgId).catch(() => {});
    }

    // 2. Check desktop bridge availability
    if (!desktopState.bridgePresent || !desktopState.botChatSupported) {
      const fallbackText = '当前在浏览器打开，无法直接调用本机模型。请在电脑桌面端打开此会话继续。';
      const savedNotice = await appendBotChatMessage(chat.id, {
        role: 'assistant',
        content: fallbackText,
        status: 'error',
      }).catch(() => null);
      if (savedNotice) {
        setChats(prev => prev.map(c => (c.id === savedNotice.chat.id ? savedNotice.chat : c)));
        setMessagesByChat(prev => ({
          ...prev,
          [chat.id]: [...(prev[chat.id] ?? []), savedNotice.message],
        }));
      }
      return;
    }

    // 3. Execute multi-provider chat turn on desktop
    const provider: BotProviderId = bot.agent || 'codex';
    const provSummary = providerSummaries.find(p => p.id === provider);
    const modelCap = findProviderModel(provider, bot.model, provSummary?.models);
    const resolvedEffort =
      modelCap.thinkingMode === 'effort'
        ? resolveSwitchedEffort(bot.effort ?? bot.reasoningEffort, modelCap)
        : null;
    const resolvedThinking =
      modelCap.thinkingMode === 'boolean'
        ? (bot.thinkingEnabled ?? modelCap.defaultThinkingEnabled ?? true)
        : null;

    const priorMessages = buildBotPriorMessages(chatMsgs, 16);

    setRunningChatId(chat.id);
    setRunningRunId(null);
    setRunningStatus(`正在调用 ${PROVIDER_META[provider].name}…`);
    try {
      const result = await botDesktopClient.startBotChatTurn({
        chatId: chat.id,
        botName: bot.name,
        soul: bot.soul,
        memory: bot.memory,
        prompt: contentToSave,
        codexThreadId: currentChat.codexThreadId,
        provider,
        accountId: provSummary?.activeAccountId ?? null,
        model: modelCap.id || bot.model || null,
        effort: resolvedEffort,
        thinkingEnabled: resolvedThinking,
        permissionMode: bot.permissionMode ?? 'default',
        ...(attachments.length > 0 ? {attachments: [...attachments]} : {}),
        ...(unreadPreamble ? {unreadAutomationPreamble: unreadPreamble} : {}),
        ...(priorMessages.length > 0 ? {priorMessages} : {}),
        enabledMcpIds: providerSupportsHostMcp(provider) ? bot.enabledMcpIds : [],
      });

      if (result.usage && result.usage.inputTokens > 0) {
        setReportedTokensByChat(prev => ({...prev, [chat.id]: result.usage!.inputTokens}));
      }

      // Insert gentle system notice if automatic account switch happened
      if (result.switchedAccountNotice) {
        const noticeMsg = await appendBotChatMessage(chat.id, {
          role: 'system',
          content: result.switchedAccountNotice,
          status: 'done',
        }).catch(() => null);
        if (noticeMsg) {
          setMessagesByChat(prev => ({
            ...prev,
            [chat.id]: [...(prev[chat.id] ?? []), noticeMsg.message],
          }));
        }
        void botDesktopClient.getProviderAccounts();
      }

      const assistantContent = result.ok
        ? (result.text || '（已完成，无文本回复）')
        : (result.error || `未能获得回复，请检查「AI 账户」中的 ${PROVIDER_META[provider].name} 登录或密钥状态后重试。`);
      const status = result.ok ? 'done' : /已取消/.test(assistantContent) ? 'cancelled' : 'error';

      const savedReply = await appendBotChatMessage(chat.id, {
        role: 'assistant',
        content: assistantContent,
        status,
        ...(result.codexThreadId ? {codexThreadId: result.codexThreadId} : {}),
      });
      setChats(prev => prev.map(c => (c.id === savedReply.chat.id ? savedReply.chat : c)));
      setMessagesByChat(prev => ({
        ...prev,
        [chat.id]: [...(prev[chat.id] ?? []), savedReply.message],
      }));
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '对话执行失败，请重试。'));
    } finally {
      setRunningChatId(null);
      setRunningRunId(null);
      setRunningStatus('');
    }
  };

  const hasDraftOrAttachments = draft.trim().length > 0 || pendingAttachments.length > 0;

  const handleSendComposer = () => {
    if (readingAttachments.current) {
      setActionError('正在读取附件，请稍后发送。');
      return;
    }
    if (!activeBot || !activeChat || !hasDraftOrAttachments || runningChatId) return;
    const text = draft;
    const atts = pendingAttachments;
    setDraft('');
    setPendingAttachments([]);
    void runTurnInChat(activeBot, activeChat, text, atts);
  };

  const handleComposerKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      handleSendComposer();
    }
  };

  const handleCancelTurn = () => {
    void botDesktopClient.cancelBotChatTurn(runningRunId ?? undefined);
  };

  const handleSelectModelFromPopover = (providerId: BotProviderId, modelId: string) => {
    if (!activeBot) return;
    const summary = providerSummaries.find(p => p.id === providerId);
    const targetCap = findProviderModel(providerId, modelId, summary?.models);
    const nextEffort = resolveSwitchedEffort(activeBot.effort ?? activeBot.reasoningEffort, targetCap);
    const nextThinking =
      targetCap.thinkingMode === 'boolean'
        ? (activeBot.thinkingEnabled ?? targetCap.defaultThinkingEnabled ?? true)
        : undefined;
    void handleUpdateActiveBot({
      agent: providerId,
      model: targetCap.id,
      effort: nextEffort,
      ...(nextThinking !== undefined ? {thinkingEnabled: nextThinking} : {}),
    });
  };

  // Automation modal & actions
  const isCustomPromptAuto = !editingAuto || editingAuto.kind === 'custom_prompt';

  const openNewAutomationModal = () => {
    setEditingAuto(null);
    setAutoName('');
    setAutoPrompt('');
    setAutoSchedule('manual');
    setAutoTime('12:00');
    setAutoEnabled(true);
    setAutoModalOpen(true);
  };

  const openEditAutomationModal = (auto: BotAutomation) => {
    setAutoMenuId(null);
    setEditingAuto(auto);
    setAutoName(auto.name);
    setAutoPrompt(auto.prompt);
    setAutoSchedule(auto.kind === 'custom_prompt' ? 'manual' : auto.scheduleKind);
    setAutoTime(auto.localTime || '12:00');
    setAutoEnabled(auto.enabled);
    setAutoModalOpen(true);
  };

  const syncCrmPolicyWithDeviceIfNeeded = async (
    nextSchedule: 'daily' | 'manual',
    nextEnabled: boolean,
    nextTime: string,
  ): Promise<boolean> => {
    const targetEnabled = nextSchedule === 'daily' && nextEnabled;
    const currentMe = me ?? (await fetchBotMe());
    const enabling = targetEnabled && !currentMe.policy.enabled;
    const timeChanged = nextTime !== currentMe.policy.localTime;
    if (standalone || (!enabling && !timeChanged)) return true;
    if (!desktopReady) {
      setActionError('开启每日定时或修改执行时间需在电脑桌面端完成确认。');
      return false;
    }
    const res = await botDesktopClient.savePolicyWithDevice({
      kind: 'crm_daily',
      expectedVersion: currentMe.policy.version,
      enabled: targetEnabled,
      localTime: nextTime,
      ...(enabling ? {desktopConfirmed: true} : {}),
    });
    if (!res.ok) {
      setActionError(res.error || '未能保存设备定时授权，请重试。');
      return false;
    }
    const refreshed = await fetchBotMe();
    setMe(refreshed);
    dispatchBotsInvalidate('bot-crm-policy');
    return true;
  };

  const handleSaveAutomation = async () => {
    if (!activeBot || !autoName.trim() || savingAuto) return;
    setSavingAuto(true);
    setActionError('');
    const effectiveSchedule = isCustomPromptAuto ? 'manual' : autoSchedule;
    try {
      if (editingAuto) {
        if (editingAuto.kind === 'crm_daily') {
          const ok = await syncCrmPolicyWithDeviceIfNeeded(effectiveSchedule, autoEnabled, autoTime);
          if (!ok) return;
        }
        const updated = await updateBotAutomation(editingAuto.id, {
          name: autoName.trim(),
          prompt: autoPrompt.trim(),
          scheduleKind: effectiveSchedule,
          localTime: autoTime,
          enabled: autoEnabled,
        });
        setAutomations(prev => prev.map(a => (a.id === updated.id ? updated : a)));
      } else {
        const created = await createBotAutomation(activeBot.id, {
          name: autoName.trim(),
          prompt: autoPrompt.trim(),
          kind: 'custom_prompt',
          scheduleKind: 'manual',
          localTime: autoTime,
          enabled: autoEnabled,
        });
        setAutomations(prev => [...prev, created]);
      }
      setAutoModalOpen(false);
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '保存自动化任务失败，请重试。'));
    } finally {
      setSavingAuto(false);
    }
  };

  const handleDeleteAutomation = async (auto: BotAutomation) => {
    setSavingAuto(true);
    setAutoMenuId(null);
    try {
      await deleteBotAutomation(auto.id);
      setAutomations(prev => prev.filter(a => a.id !== auto.id));
      if (auto.kind === 'crm_daily') {
        fetchBotMe().then(setMe).catch(() => {});
        dispatchBotsInvalidate('bot-crm-policy');
      }
      setAutoModalOpen(false);
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '删除自动化失败，请重试。'));
    } finally {
      setSavingAuto(false);
    }
  };

  const handleToggleAutomationEnabled = async (auto: BotAutomation) => {
    setAutoMenuId(null);
    setActionError('');
    try {
      const nextEnabled = !auto.enabled;
      const nextSchedule = auto.kind === 'crm_daily' && nextEnabled ? 'daily' : auto.scheduleKind;
      if (auto.kind === 'crm_daily') {
        const ok = await syncCrmPolicyWithDeviceIfNeeded(nextSchedule, nextEnabled, auto.localTime);
        if (!ok) return;
      }
      const updated = await updateBotAutomation(auto.id, {
        ...(auto.kind === 'crm_daily' && nextEnabled ? {scheduleKind: 'daily'} : {}),
        enabled: nextEnabled,
      });
      setAutomations(prev => prev.map(a => (a.id === updated.id ? updated : a)));
      if (auto.kind === 'crm_daily') {
        fetchBotMe().then(setMe).catch(() => {});
      }
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '更新自动化状态失败'));
    }
  };

  const handleRunAutomationNow = async (auto: BotAutomation) => {
    if (!activeBot || localRunningAutoIds[auto.id]) return;
    setAutoMenuId(null);
    setActionError('');

    if (auto.kind === 'crm_daily') {
      if (!me || me.policy.approvedAccounts.length === 0) {
        setRightTab('settings');
        setActionError('请先在右侧「设置 → 连接器」勾选至少一个聊天账号后再运行。');
        return;
      }
      const opId = generateBotOperationId('crm-auto');
      const autoSyncUnbound = activeBot.autoSyncUnbound !== false;
      setLocalRunningAutoIds(prev => ({...prev, [auto.id]: true}));
      try {
        if (desktopReady && desktopState.schedulerSupported) {
          const res = await botDesktopClient.triggerOwnRun({
            operationId: opId,
            kind: 'crm_daily',
            autoSyncUnbound,
            automationId: auto.id,
          });
          if (!res.ok) {
            setLocalRunningAutoIds(prev => {
              const next = {...prev};
              delete next[auto.id];
              return next;
            });
            setActionError(res.error || '未能启动 CRM 整理任务，请重试。');
            return;
          }
        } else {
          await createBotRun({
            operationId: opId,
            kind: 'crm_daily',
            autoSyncUnbound,
            automationId: auto.id,
          });
        }
        setAutomations(prev => prev.map(a => (a.id === auto.id ? {...a, running: true, lastStatus: '正在整理授权聊天账号的客户对话…'} : a)));
        notify({text: `已启动「${auto.name}」，结果将同步写入主聊天与右侧事项`, kind: 'info'});
        dispatchBotsInvalidate('bots-automation-run');
        if (activeHomeChat) {
          setActiveChatId(activeHomeChat.id);
          void reloadChatMessages(activeHomeChat.id);
        }
      } catch (err) {
        setLocalRunningAutoIds(prev => {
          const next = {...prev};
          delete next[auto.id];
          return next;
        });
        setActionError(readableError(err instanceof Error ? err.message : '', '未能启动 CRM 整理，请重试。'));
      }
      return;
    }

    // Custom prompt automation: spin row in right pane & land as collapsible automation_result card in Home Chat
    const homeChat = activeHomeChat;
    if (!homeChat) return;
    setActiveChatId(homeChat.id);
    const runId = generateBotOperationId('auto');
    const startedAt = new Date().toISOString();
    const prompt = auto.prompt.trim() || `请执行自动化任务：${auto.name}`;

    setLocalRunningAutoIds(prev => ({...prev, [auto.id]: true}));
    const tempRunningMsgId = `temp-auto:${runId}`;
    const runningNote: BotAutomationResultNote = {
      automationId: auto.id,
      automationName: auto.name,
      botName: activeBot.name,
      runId,
      trigger: 'manual',
      outcome: 'running',
      result: `正在运行「${auto.name}」…`,
      at: startedAt,
    };
    setMessagesByChat(prev => ({
      ...prev,
      [homeChat.id]: [
        ...(prev[homeChat.id] ?? []),
        {
          id: tempRunningMsgId,
          botId: activeBot.id,
          chatId: homeChat.id,
          role: 'automation_result',
          content: runningNote.result,
          status: 'running',
          automationResult: runningNote,
          createdAt: startedAt,
        },
      ],
    }));

    try {
      let outcome: BotAutomationResultNote['outcome'] = 'failed';
      let resultText = '';
      if (!desktopState.bridgePresent || !desktopState.botChatSupported) {
        resultText = '当前在浏览器打开，无法在本机执行自动化任务。请在电脑桌面端运行。';
      } else {
        const provider: BotProviderId = activeBot.agent || 'codex';
        const provSummary = providerSummaries.find(p => p.id === provider);
        const modelCap = findProviderModel(provider, activeBot.model, provSummary?.models);
        const resolvedEffort =
          modelCap.thinkingMode === 'effort'
            ? resolveSwitchedEffort(activeBot.effort ?? activeBot.reasoningEffort, modelCap)
            : null;
        const resolvedThinking =
          modelCap.thinkingMode === 'boolean'
            ? (activeBot.thinkingEnabled ?? modelCap.defaultThinkingEnabled ?? true)
            : null;

        const res = await botDesktopClient.startBotChatTurn({
          chatId: `auto:${auto.id}:${runId}`,
          botName: activeBot.name,
          soul: activeBot.soul,
          memory: activeBot.memory,
          prompt,
          provider,
          accountId: provSummary?.activeAccountId ?? null,
          model: modelCap.id || activeBot.model || null,
          effort: resolvedEffort,
          thinkingEnabled: resolvedThinking,
          permissionMode: activeBot.permissionMode ?? 'default',
          enabledMcpIds: providerSupportsHostMcp(provider) ? activeBot.enabledMcpIds : [],
        });
        outcome = res.ok ? 'finished' : 'failed';
        resultText = res.ok
          ? (res.text || '自动化任务已完成。')
          : (res.error || '自动化未能完成，请检查模型账户后重试。');
      }

      const finalNote: BotAutomationResultNote = {
        automationId: auto.id,
        automationName: auto.name,
        botName: activeBot.name,
        runId,
        trigger: 'manual',
        outcome,
        result: resultText,
        at: new Date().toISOString(),
        readWith: null,
      };
      const saved = await appendBotChatMessage(homeChat.id, {
        role: 'automation_result',
        content: resultText,
        status: outcome === 'finished' ? 'done' : 'error',
        automationResult: finalNote,
      });
      setChats(prev => prev.map(c => (c.id === saved.chat.id ? saved.chat : c)));
      setMessagesByChat(prev => ({
        ...prev,
        [homeChat.id]: [
          ...(prev[homeChat.id] ?? []).filter(m => m.id !== tempRunningMsgId),
          saved.message,
        ],
      }));
      const updated = await updateBotAutomation(auto.id, {
        markRun: true,
        lastStatus: outcome === 'finished' ? '已完成' : '未能完成',
      });
      setAutomations(prev => prev.map(a => (a.id === updated.id ? {...updated, running: false} : a)));
    } catch (err) {
      setMessagesByChat(prev => ({
        ...prev,
        [homeChat.id]: (prev[homeChat.id] ?? []).filter(m => m.id !== tempRunningMsgId),
      }));
      setActionError(readableError(err instanceof Error ? err.message : '', '执行自动化任务失败，请重试。'));
    } finally {
      setLocalRunningAutoIds(prev => {
        const next = {...prev};
        delete next[auto.id];
        return next;
      });
    }
  };

  const decideReview = async (items: BotReviewItem[], status: 'accepted' | 'rejected') => {
    if (deciding || !items.length) return;
    setDeciding(true);
    setActionError('');
    try {
      let notice = status === 'accepted' ? '已处理 ' + items.length + ' 条建议' : '已忽略建议';
      if (status === 'accepted' || items.some(item => item.tagSuggestion)) {
        const [snapshot, latest] = await Promise.all([crm.refresh(), pendingReview(handledRef.current)]);
        if (generation !== sessionGeneration) return;
        if (!snapshot || items.some(item => !latest.items.some(row => reviewKey(row) === reviewKey(item)))) {
          throw new Error('客户或建议有更新，请核对后重试。');
        }
        const request = reviewActions(items, status, snapshot);
        if (request.commands.length) await crm.execute(request, items.length === 1 ? items[0].customerId : undefined);
        else notice = '客户画像已有记录，已保留原内容。';
      }
      if (generation !== sessionGeneration) return;
      // Only tags have a server-side decision. Hide other handled evidence for this session.
      const next = new Set(handledRef.current);
      for (const item of items) next.add(reviewKey(item));
      handledRef.current = next;
      setHandled(next);
      notify({text: notice, kind: 'success'});
    } catch (err) {
      setActionError(readableError(err instanceof Error ? err.message : '', '未能保存处理结果，请重试。'));
    } finally {
      setDeciding(false);
      if (generation === sessionGeneration) void loadWorkspace(undefined, true);
    }
  };

  const handlePolicySaved = (policy: BotPolicy) => {
    setMe(prev => (prev ? {...prev, policy} : prev));
  };

  // Model selector popover models list
  const popoverProviderSummary = useMemo(
    () => providerSummaries.find(p => p.id === modelPopoverProvider) ?? null,
    [providerSummaries, modelPopoverProvider],
  );
  const popoverModels = useMemo(() => {
    const base = popoverProviderSummary?.models?.length
      ? popoverProviderSummary.models
      : DEFAULT_PROVIDER_MODELS[modelPopoverProvider];
    const q = modelSearch.trim().toLowerCase();
    if (!q) return base;
    return base.filter(m => m.label.toLowerCase().includes(q) || m.id.toLowerCase().includes(q));
  }, [popoverProviderSummary, modelPopoverProvider, modelSearch]);

  // Composer model pill label
  const modelPillLabel = useMemo(() => {
    if (activeModelCap.thinkingMode === 'effort' && activeEffort) {
      return `${activeModelCap.label} ${EFFORT_ZH_LABELS[activeEffort]}`;
    }
    if (activeModelCap.thinkingMode === 'boolean' && activeThinkingEnabled) {
      return `${activeModelCap.label} 深度思考`;
    }
    return activeModelCap.label;
  }, [activeModelCap, activeEffort, activeThinkingEnabled]);

  // ===== Render Left Pane =====
  const leftPaneContent = (
    <div className="bots-orca-left">
      <div className="bots-orca-left-head">
        <span className="bots-orca-left-title">Bots</span>
        <div className="bots-orca-left-actions">
          <button
            type="button"
            className={`icon-btn${searchOpen ? ' is-active' : ''}`}
            aria-label="搜索 Bots"
            title="搜索"
            onClick={() => {
              setSearchOpen(prev => {
                if (prev) setSearchQuery('');
                return !prev;
              });
            }}
          >
            <MagnifyingGlass size={15} aria-hidden="true"/>
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="新建 Bot"
            title="新建 Bot"
            onClick={() => setNewBotOpen(true)}
          >
            <Plus size={15} aria-hidden="true"/>
          </button>
        </div>
      </div>

      {searchOpen && (
        <div className="bots-orca-search">
          <input
            type="search"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="搜索 Bot 或会话…"
            autoFocus
          />
        </div>
      )}

      <div className="bots-orca-list">
        {loading ? (
          <WorkspaceSkeleton/>
        ) : loadError && !bots.length ? null : filteredBots.length === 0 ? (
          <div className="bots-orca-empty-left">
            <p>{searchQuery ? '没有匹配的 Bot' : '还没有 Bot'}</p>
            {!searchQuery && (
              <button type="button" className="btn primary" onClick={() => setNewBotOpen(true)}>
                <Plus size={14} aria-hidden="true"/>
                <span>新建 Bot</span>
              </button>
            )}
          </div>
        ) : (
          filteredBots.map(bot => {
            const isSelectedBot = activeBot?.id === bot.id;
            const botChats = chats.filter(c => c.botId === bot.id);
            const latestChat = [...botChats].sort(
              (a, b) => Date.parse(b.lastMessageAt || b.updatedAt) - Date.parse(a.lastMessageAt || a.updatedAt),
            )[0];
            const preview = latestChat?.lastMessagePreview || bot.description || '点击开始对话';
            const timeLabel = formatRelativeBotTime(latestChat?.lastMessageAt || bot.updatedAt, nowMs);
            const isRenaming = renamingBotId === bot.id;

            return (
              <div key={bot.id} className={`bots-orca-bot-group${isSelectedBot ? ' is-selected' : ''}`}>
                <div
                  className={`bots-orca-bot-card${isSelectedBot ? ' is-active' : ''}`}
                  onClick={() => {
                    setActiveBotId(bot.id);
                    const home = botChats.find(c => c.isHome) ?? botChats[0];
                    if (home) setActiveChatId(home.id);
                    if (layoutMode === 'single-column') closeDrawer(false);
                  }}
                >
                  <span className="bots-orca-avatar" aria-hidden="true">
                    <BotAvatarIcon avatar={bot.avatar} size={18}/>
                  </span>
                  <div className="bots-orca-bot-body">
                    <div className="bots-orca-bot-top">
                      {isRenaming ? (
                        <input
                          type="text"
                          className="bots-inline-rename-input"
                          value={renameDraft}
                          maxLength={60}
                          autoFocus
                          onClick={e => e.stopPropagation()}
                          onChange={e => setRenameDraft(e.target.value)}
                          onBlur={() => void commitRenameBot(bot)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void commitRenameBot(bot);
                            } else if (e.key === 'Escape') {
                              setRenamingBotId(null);
                            }
                          }}
                        />
                      ) : (
                        <strong
                          className="bots-orca-bot-name"
                          title="双击重命名"
                          onDoubleClick={e => {
                            e.stopPropagation();
                            startRenameBot(bot);
                          }}
                        >
                          {bot.name}
                        </strong>
                      )}
                      {!isRenaming && (
                        <span className="bots-orca-time bot-tabular">{timeLabel}</span>
                      )}
                    </div>
                    <p className="bots-orca-preview">{preview}</p>
                  </div>
                </div>

                {isSelectedBot && (
                  <ul className="bots-orca-thread-list" aria-label={`${bot.name} 的会话`}>
                    {botChats.map(chat => {
                      const activeThread = activeChat?.id === chat.id;
                      return (
                        <li key={chat.id} className="bots-orca-thread-item">
                          <button
                            type="button"
                            className={`bots-orca-thread-btn${activeThread ? ' is-active' : ''}`}
                            onClick={() => {
                              setActiveBotId(bot.id);
                              setActiveChatId(chat.id);
                              if (layoutMode === 'single-column') closeDrawer(false);
                            }}
                          >
                            {chat.isHome ? (
                              <House size={13} aria-hidden="true"/>
                            ) : (
                              <ChatCircleText size={13} aria-hidden="true"/>
                            )}
                            <span className="bots-orca-thread-title">{chat.title}</span>
                            <span className="bots-orca-time bot-tabular">
                              {formatRelativeBotTime(chat.lastMessageAt || chat.createdAt, nowMs)}
                            </span>
                          </button>
                          {!chat.isHome && (
                            <button
                              type="button"
                              className="bots-orca-thread-del"
                              aria-label={`删除 ${chat.title}`}
                              title="删除会话"
                              onClick={e => {
                                e.stopPropagation();
                                void handleDeleteOrClearChat(chat);
                              }}
                            >
                              <X size={12} aria-hidden="true"/>
                            </button>
                          )}
                        </li>
                      );
                    })}
                    <li className="bots-orca-thread-item">
                      <button
                        type="button"
                        className="bots-orca-thread-add"
                        onClick={() => void handleCreateChat(bot)}
                      >
                        <Plus size={12} aria-hidden="true"/>
                        <span>新会话</span>
                      </button>
                    </li>
                  </ul>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );

  // ===== Render Right Pane =====
  const rightPaneContent = activeBot ? (
    <div className="bots-orca-right">
      {rightTab === 'settings' ? (
        <BotSettingsView
          bot={activeBot}
          me={me}
          desktopState={desktopState}
          onUpdateBot={handleUpdateActiveBot}
          onDeleteBot={handleDeleteActiveBot}
          onPolicySaved={handlePolicySaved}
          onReloadMe={async () => {
            await loadWorkspace(undefined, true);
          }}
          onExit={() => setRightTab('home')}
          onTidyMemoryNow={() => {
            if (!activeHomeChat) return;
            setRightTab('home');
            setActiveChatId(activeHomeChat.id);
            void runTurnInChat(
              activeBot,
              activeHomeChat,
              '请帮我整理近期对话中值得长期保留的客户偏好、报价规则与工作要点，输出精简后的 MEMORY.md 建议内容。',
            );
          }}
        />
      ) : (
        <>
          <div className="bots-orca-right-tabs" role="tablist" aria-label="Bot 面板">
            <button
              type="button"
              role="tab"
              aria-selected={true}
              className="bots-right-tab is-active"
              onClick={() => setRightTab('home')}
            >
              <House size={14} aria-hidden="true"/>
              <span>主页</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={false}
              className="bots-right-tab"
              onClick={() => setRightTab('settings')}
            >
              <GearSix size={14} aria-hidden="true"/>
              <span>设置</span>
            </button>
          </div>

          <div className="bots-orca-right-body">
            <div className="bots-orca-home">
              {/* Bot identity header with live running automation status subtitle */}
              <div className="bots-orca-profile-head">
                <span className="bots-orca-avatar is-lg" aria-hidden="true">
                  <BotAvatarIcon avatar={activeBot.avatar} size={22}/>
                </span>
                <div className="bots-orca-profile-copy">
                  {renamingBotId === activeBot.id ? (
                    <input
                      type="text"
                      className="bots-inline-rename-input"
                      value={renameDraft}
                      maxLength={60}
                      autoFocus
                      onChange={e => setRenameDraft(e.target.value)}
                      onBlur={() => void commitRenameBot(activeBot)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void commitRenameBot(activeBot);
                        } else if (e.key === 'Escape') {
                          setRenamingBotId(null);
                        }
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="bots-orca-profile-name-btn"
                      title="点击重命名"
                      onClick={() => startRenameBot(activeBot)}
                    >
                      <strong>{activeBot.name}</strong>
                      <NotePencil size={12} className="bots-edit-pencil" aria-hidden="true"/>
                    </button>
                  )}
                  <p className={`bots-orca-profile-desc${runningAutomation ? ' is-running' : ''}`}>
                    {runningAutomation
                      ? `正在运行「${runningAutomation.name}」…`
                      : activeBot.paused
                        ? '已暂停'
                        : `${PROVIDER_META[activeAgent].name} · ${activeModelCap.label}`}
                  </p>
                </div>
                <div className="bots-orca-profile-actions">
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Bot 设置"
                    title="Bot 设置"
                    onClick={() => setRightTab('settings')}
                  >
                    <GearSix size={15} aria-hidden="true"/>
                  </button>
                  <div className="bots-menu-anchor" data-right-menu-anchor="">
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="更多操作"
                      aria-expanded={rightMenuOpen}
                      onClick={() => setRightMenuOpen(prev => !prev)}
                    >
                      <DotsThree size={16} aria-hidden="true"/>
                    </button>
                    {rightMenuOpen && (
                      <div className="bots-dropdown-menu" role="menu">
                        <button type="button" role="menuitem" onClick={() => startRenameBot(activeBot)}>
                          <NotePencil size={13} aria-hidden="true"/>
                          <span>重命名</span>
                        </button>
                        <button type="button" role="menuitem" onClick={() => void handleCreateChat(activeBot)}>
                          <Plus size={13} aria-hidden="true"/>
                          <span>新建会话</span>
                        </button>
                        {activeChat && (
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => void handleDeleteOrClearChat(activeChat)}
                          >
                            <Trash size={13} aria-hidden="true"/>
                            <span>{activeChat.isHome ? '清空主聊天' : '删除当前会话'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          role="menuitem"
                          className="is-danger"
                          onClick={() => {
                            setRightMenuOpen(false);
                            setRightTab('settings');
                          }}
                        >
                          <GearSix size={13} aria-hidden="true"/>
                          <span>管理 / 删除 Bot</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Section 1: Items (事项) */}
              <section ref={itemsSectionRef} className="bots-home-section">
                <div className="bots-home-section-head">
                  <h3>事项</h3>
                  {activePendingReviewItems.length > 1 && (
                    <button type="button" className="btn quiet bots-adopt-all" disabled={deciding}
                      title={'采纳当前显示的 ' + activePendingReviewItems.length + ' 条客户建议'}
                      onClick={() => void decideReview(activePendingReviewItems, 'accepted')}>
                      一键全部采纳
                    </button>
                  )}
                  {totalItemsCount > 0 && (
                    <span className="bots-home-count bot-tabular">{totalItemsCount}</span>
                  )}
                </div>

                {totalItemsCount === 0 ? (
                  <div className="bots-items-empty">
                    <strong className="bots-items-empty-title">还没有事项</strong>
                    <p>当 {activeBot.name} 为你接手任务时，会在这里显示它正在做什么，以及需要你做什么</p>
                  </div>
                ) : (
                  <div className="bots-items-list">
                    {activePendingPrefills.map(proposal => (
                      <div key={proposal.runId} className="bots-item-card">
                        <div className="bots-item-top">
                          <span className="bots-item-badge">
                            <FileText size={12} aria-hidden="true"/>
                            <span>单证预填</span>
                          </span>
                          <Link
                            className="bots-item-link"
                            to={`/bots/prefill/${encodeURIComponent(proposal.runId)}`}
                          >
                            <span>去核对</span>
                            <ArrowSquareOut size={12} aria-hidden="true"/>
                          </Link>
                        </div>
                        <strong className="bots-item-title">{proposal.customerName || proposal.peerName}</strong>
                        <p className="bots-item-desc">
                          {proposal.payload?.items?.length
                            ? `提取到 ${proposal.payload.items.length} 行产品，确认后新建报价单`
                            : '点击查看预填详情'}
                        </p>
                      </div>
                    ))}

                    {activePendingReviewItems.map(item => {
                      const hints = extractProfileHintEntries(item.profileHints);
                      const tag = item.tagSuggestion;
                      return (
                        <div key={item.id} className="bots-item-card">
                          <div className="bots-item-top">
                            <span className="bots-item-badge">
                              <span>
                                {item.kind === 'tag_suggestion'
                                  ? '客户标签'
                                  : item.kind === 'stage_hint'
                                    ? '商机阶段'
                                    : item.kind === 'followup_draft'
                                      ? '跟进草稿'
                                      : '客户画像'}
                              </span>
                            </span>
                            <Link className="bots-item-link" to={customerDetailUrl(item.customerId)}>
                              <span>查看客户</span>
                            </Link>
                          </div>
                          <strong className="bots-item-title">{item.customerName || item.peerName}</strong>
                          {tag ? (
                            <p className="bots-item-desc">
                              建议打标「{tag.payload.tagLabel}」：{tag.payload.reason}
                            </p>
                          ) : item.stageHint ? (
                            <p className="bots-item-desc">
                              建议推进至：{CRM_STAGE_LABELS[item.stageHint] ?? item.stageHint}
                            </p>
                          ) : item.followupDraft ? (
                            <p className="bots-item-desc">{item.followupDraft.summary}</p>
                          ) : (
                            <p className="bots-item-desc">
                              {hints.map(h => `${h.label}：${h.value}`).join(' · ') || '有可补充的客户信息'}
                            </p>
                          )}
                          <div className="bots-item-actions">
                            <button type="button" className="btn primary" disabled={deciding}
                              onClick={() => void decideReview([item], 'accepted')}>
                              <Check size={12} aria-hidden="true"/>
                              <span>采纳</span>
                            </button>
                            <button type="button" className="btn quiet" disabled={deciding}
                              onClick={() => void decideReview([item], 'rejected')}>
                              忽略
                            </button>
                          </div>
                        </div>
                      );
                    })}

                    {activeSilentHints.map((hint: BotSilentFollowupHint) => (
                      <div key={hint.id} className="bots-item-card">
                        <div className="bots-item-top">
                          <span className="bots-item-badge">沉默跟进</span>
                          {hint.platform && hint.threadId ? (
                            <Link className="bots-item-link" to={threadChatUrl(hint.platform, hint.threadId)}>
                              <span>去聊天</span>
                            </Link>
                          ) : (
                            <Link className="bots-item-link" to={customerDetailUrl(hint.customerId)}>
                              <span>查看</span>
                            </Link>
                          )}
                        </div>
                        <strong className="bots-item-title">{hint.customerName}</strong>
                        <p className="bots-item-desc">{hint.reason}</p>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Section 2: Automations (Orca BotPanelRow style with live spinner & hover actions) */}
              <section className="bots-home-section">
                <div className="bots-home-section-head">
                  <h3>自动化</h3>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="新建自动化"
                    title="新建自动化"
                    onClick={openNewAutomationModal}
                  >
                    <Plus size={14} aria-hidden="true"/>
                  </button>
                </div>

                {activeBotAutomations.length === 0 ? (
                  <div className="bots-items-empty">
                    <p>在聊天中让 {activeBot.name} 按计划运行任务，或点击右上角 + 添加自动化</p>
                  </div>
                ) : (
                  <div className="bots-auto-list">
                    {activeBotAutomations.map(auto => {
                      const isFailed = auto.enabled && /失败|错误|未能完成|failed/i.test(auto.lastStatus);
                      const isRunning = Boolean(auto.running);
                      const isPaused = !auto.enabled && !isRunning;
                      const menuOpen = autoMenuId === auto.id;
                      const rightMeta = isRunning
                        ? '运行中…'
                        : isFailed
                          ? '未能完成'
                          : isPaused
                            ? '已暂停'
                            : auto.scheduleKind === 'daily'
                              ? `每天 ${auto.localTime}`
                              : '手动';

                      return (
                        <div
                          key={auto.id}
                          className={`bots-auto-row${isRunning ? ' is-running' : ''}${isFailed ? ' is-failed' : ''}${isPaused ? ' is-paused' : ''}${menuOpen ? ' has-menu-open' : ''}`}
                        >
                          <button
                            type="button"
                            className="bots-auto-main"
                            title={`${auto.name} · ${rightMeta}${auto.lastRunAt ? ` · 上次 ${formatRelativeBotTime(auto.lastRunAt, nowMs)}` : ''}`}
                            onClick={() => openEditAutomationModal(auto)}
                          >
                            <span className="bots-auto-state-icon" aria-hidden="true">
                              {isRunning ? (
                                <span className="bots-spinner-ring"/>
                              ) : isFailed ? (
                                <WarningCircle size={14} className="bot-icon-danger"/>
                              ) : isPaused ? (
                                <Pause size={13}/>
                              ) : (
                                <Clock size={14}/>
                              )}
                            </span>
                            <span className="bots-auto-name">{auto.name}</span>
                          </button>

                          <span className={`bots-auto-when bot-tabular${isRunning ? ' is-running' : ''}${isFailed ? ' is-failed' : ''}`}>
                            {rightMeta}
                          </span>

                          <div className="bots-auto-hover-actions" data-auto-menu-anchor="">
                            <button
                              type="button"
                              className="icon-btn"
                              title="立即运行"
                              aria-label={`立即运行 ${auto.name}`}
                              disabled={isRunning}
                              onClick={() => void handleRunAutomationNow(auto)}
                            >
                              <Play size={13} aria-hidden="true"/>
                            </button>
                            <button
                              type="button"
                              className="icon-btn"
                              title={auto.enabled ? '暂停' : '恢复'}
                              aria-label={auto.enabled ? `暂停 ${auto.name}` : `恢复 ${auto.name}`}
                              onClick={() => void handleToggleAutomationEnabled(auto)}
                            >
                              {auto.enabled ? <Pause size={13} aria-hidden="true"/> : <Play size={13} aria-hidden="true"/>}
                            </button>
                            <div className="bots-menu-anchor">
                              <button
                                type="button"
                                className="icon-btn"
                                title="更多操作"
                                aria-label={`${auto.name} 更多操作`}
                                aria-expanded={menuOpen}
                                onClick={() => setAutoMenuId(prev => (prev === auto.id ? null : auto.id))}
                              >
                                <DotsThree size={14} aria-hidden="true"/>
                              </button>
                              {menuOpen && (
                                <div className="bots-dropdown-menu" role="menu">
                                  <button
                                    type="button"
                                    role="menuitem"
                                    disabled={isRunning}
                                    onClick={() => void handleRunAutomationNow(auto)}
                                  >
                                    <Play size={13} aria-hidden="true"/>
                                    <span>立即运行</span>
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => void handleToggleAutomationEnabled(auto)}
                                  >
                                    <Pause size={13} aria-hidden="true"/>
                                    <span>{auto.enabled ? '暂停计划' : '恢复计划'}</span>
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => openEditAutomationModal(auto)}
                                  >
                                    <NotePencil size={13} aria-hidden="true"/>
                                    <span>编辑自动化</span>
                                  </button>
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="is-danger"
                                    onClick={() => void handleDeleteAutomation(auto)}
                                  >
                                    <Trash size={13} aria-hidden="true"/>
                                    <span>删除</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          </div>
        </>
      )}
    </div>
  ) : (
    <div className="bots-orca-right">
      <div className="bots-orca-right-body">
        {loading ? <WorkspaceSkeleton/> : !loadError && <p className="bots-orca-muted">请选择或新建一个 Bot</p>}
      </div>
    </div>
  );

  // ===== Main 3-Pane Render =====
  return (
    <div
      ref={containerRef}
      className={`bots-orca-shell is-${layoutMode}`}
      data-layout-mode={layoutMode}
    >
      {/* Left Pane */}
      {layoutMode !== 'single-column' && (
        <aside className="bots-pane bots-pane-left" aria-label="Bots 列表">
          {leftPaneContent}
        </aside>
      )}

      {/* Center Pane: Orca-style Bot Chat Window */}
      <section className="bots-pane bots-pane-center" aria-label="Bot 对话" {...dropHandlers}>
        {dragging && activeChat && (
          <div className="bots-drop-overlay" role="status">
            <UploadSimple size={28} aria-hidden="true"/>
            <span>松开即可添加到对话，支持图片与文档（最多 6 个）</span>
          </div>
        )}
        {/* Top Thread Tabs Bar */}
        <header className="bots-chat-topbar">
          <div className="bots-chat-tabs-row">
            {layoutMode === 'single-column' && (
              <button
                ref={leftDrawerBtnRef}
                type="button"
                className="icon-btn"
                aria-label="展开 Bots 列表"
                onClick={() => setDrawer(prev => (prev === 'left' ? 'none' : 'left'))}
              >
                <List size={16} aria-hidden="true"/>
              </button>
            )}

            <div className="bots-chat-tabs" role="tablist" aria-label="会话标签页">
              {activeBotChats.map(chat => {
                const selected = activeChat?.id === chat.id;
                return (
                  <div
                    key={chat.id}
                    className={`bots-chat-tab${selected ? ' is-active' : ''}`}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      className="bots-chat-tab-btn"
                      onClick={() => setActiveChatId(chat.id)}
                    >
                      {chat.isHome ? (
                        <House size={13} aria-hidden="true"/>
                      ) : (
                        <ChatCircleText size={13} aria-hidden="true"/>
                      )}
                      <span>{chat.title}</span>
                    </button>
                    {!chat.isHome && (
                      <button
                        type="button"
                        className="bots-chat-tab-close"
                        aria-label={`关闭 ${chat.title}`}
                        onClick={() => void handleDeleteOrClearChat(chat)}
                      >
                        <X size={11} aria-hidden="true"/>
                      </button>
                    )}
                  </div>
                );
              })}

              {activeBot && (
                <button
                  type="button"
                  className="bots-chat-tab-add"
                  aria-label="新建会话"
                  title="新建会话"
                  onClick={() => void handleCreateChat(activeBot)}
                >
                  <Plus size={14} aria-hidden="true"/>
                </button>
              )}
            </div>
          </div>

          <div className="bots-chat-topbar-right">
            {activeBot && (
              <button
                type="button"
                className={`icon-btn${rightTab === 'settings' ? ' is-active' : ''}`}
                aria-label="Bot 设置"
                title="Bot 设置"
                onClick={() => {
                  setRightTab(prev => (prev === 'settings' ? 'home' : 'settings'));
                  if (layoutMode !== 'three-pane') setDrawer('right');
                }}
              >
                <GearSix size={16} aria-hidden="true"/>
              </button>
            )}
            {layoutMode !== 'three-pane' && (
              <button
                ref={rightDrawerBtnRef}
                type="button"
                className="icon-btn"
                aria-label="展开右侧面板"
                onClick={() => setDrawer(prev => (prev === 'right' ? 'none' : 'right'))}
              >
                <SlidersHorizontal size={16} aria-hidden="true"/>
              </button>
            )}
          </div>
        </header>

        {loadError && (
          <div className="bots-center-banner is-danger" role="alert">
            <WarningCircle size={15} aria-hidden="true"/>
            <span>{loadError}</span>
            <button type="button" className="btn quiet" onClick={() => void loadWorkspace()}>
              <ArrowsClockwise size={13} aria-hidden="true"/>
              <span>重试</span>
            </button>
          </div>
        )}

        {actionError && (
          <div className="bots-center-banner is-danger" role="alert">
            <WarningCircle size={15} aria-hidden="true"/>
            <span>{actionError}</span>
            <button
              type="button"
              className="icon-btn"
              aria-label="关闭提示"
              onClick={() => setActionError('')}
            >
              <X size={13} aria-hidden="true"/>
            </button>
          </div>
        )}

        {/* Chat Stream / Orca Empty State */}
        <div className="bots-chat-scroll">
          {loading ? (
            <WorkspaceSkeleton/>
          ) : loadError && !activeBot ? null : !activeBot ? (
            <div className="bots-chat-empty">
              <div className="bots-chat-empty-icon">
                <BotAvatarIcon avatar="robot" size={28}/>
              </div>
              <h2>还没有 Bot</h2>
              <p>新建一个 Bot，自定义灵魂、定时自动化与 MCP 工具，直接在聊天中交办任务。</p>
              <button type="button" className="btn primary" onClick={() => setNewBotOpen(true)}>
                <Plus size={15} aria-hidden="true"/>
                <span>新建 Bot</span>
              </button>
            </div>
          ) : loadingMessages && activeMessages.length === 0 ? (
            <WorkspaceSkeleton/>
          ) : activeMessages.length === 0 && runningChatId !== activeChat?.id ? (
            <div className="bots-chat-empty">
              <div className="bots-chat-empty-icon">
                <BotAvatarIcon avatar={activeBot.avatar} size={30}/>
              </div>
              <h2>开始与 {activeBot.name} 聊天</h2>
              <p>{activeBot.description || '发送消息开始对话，或使用右侧自动化按计划执行任务'}</p>
            </div>
          ) : (
            <div className="bots-messages">
              {activeMessages.map(msg => {
                // Orca NativeChatAutomationResultRow collapsible card
                if (msg.role === 'automation_result' && msg.automationResult) {
                  const note = msg.automationResult;
                  const isRunning = note.outcome === 'running';
                  const isFailed = note.outcome === 'failed';
                  const isExpanded =
                    expandedResultIds[msg.id] !== undefined
                      ? expandedResultIds[msg.id]
                      : msg.id === latestUnreadResultId;
                  const botDisplayName = note.botName || activeBot.name;
                  const paragraphs = (note.result || msg.content)
                    .split(/\n{2,}/)
                    .map(p => p.trim())
                    .filter(Boolean);

                  return (
                    <article
                      key={msg.id}
                      className={`bots-auto-result-card${isRunning ? ' is-running' : ''}${isFailed ? ' is-failed' : ''}${isExpanded ? ' is-open' : ''}`}
                    >
                      <button
                        type="button"
                        className="bots-auto-result-head"
                        aria-expanded={isExpanded}
                        onClick={() =>
                          setExpandedResultIds(prev => ({...prev, [msg.id]: !isExpanded}))
                        }
                      >
                        <span className="bots-auto-result-lead">
                          <span className="bots-auto-result-icon" aria-hidden="true">
                            {isRunning ? (
                              <span className="bots-spinner-ring"/>
                            ) : isFailed ? (
                              <WarningCircle size={14} className="bot-icon-danger"/>
                            ) : (
                              <Clock size={14}/>
                            )}
                          </span>
                          <span className="bots-auto-result-title">
                            {automationTriggerLabel(note.trigger)} · <strong>{note.automationName}</strong> ·{' '}
                            <span className={isFailed ? 'is-danger-text' : undefined}>
                              {automationOutcomeLabel(note.outcome)}
                            </span>
                          </span>
                        </span>
                        <span className="bots-auto-result-end">
                          {isExpanded ? <CaretUp size={13} aria-hidden="true"/> : <CaretDown size={13} aria-hidden="true"/>}
                          <span className="bots-auto-result-time bot-tabular">
                            {formatShanghaiClockTime(note.at)}
                          </span>
                        </span>
                      </button>

                      {isExpanded && (
                        <div className="bots-auto-result-body">
                          <div className="bots-auto-result-content">
                            {paragraphs.length > 0
                              ? paragraphs.map((p, idx) => <p key={idx}>{p}</p>)
                              : <p>{automationOutcomeLabel(note.outcome)}</p>}
                          </div>

                          {note.stats && (
                            <div className="bots-auto-result-stats bot-tabular">
                              <span>扫描单聊 {note.stats.totalThreads}</span>
                              <span>匹配客户 {note.stats.matchedCustomers}</span>
                              {note.stats.createdCustomers > 0 && (
                                <span>新入库 {note.stats.createdCustomers}</span>
                              )}
                              {typeof note.stats.suggestionCount === 'number' && (
                                <span>提炼建议 {note.stats.suggestionCount}</span>
                              )}
                            </div>
                          )}

                          {!isRunning && (
                            <p className="bots-auto-result-read-note">
                              {note.readWith
                                ? `${botDisplayName} 已随你的下一条消息读取此结果`
                                : `${botDisplayName} 尚未读取此结果，它会随你的下一条消息一起发送`}
                            </p>
                          )}

                          <div className="bots-auto-result-actions">
                            <button
                              type="button"
                              className="bots-auto-result-link"
                              onClick={() => setInspectingResult(note)}
                            >
                              打开运行
                            </button>
                            <button
                              type="button"
                              className="bots-auto-result-link is-muted"
                              onClick={() =>
                                setExpandedResultIds(prev => ({...prev, [msg.id]: false}))
                              }
                            >
                              收起
                            </button>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                }

                // Subtle inline system notice (e.g. automatic account switch)
                if (msg.role === 'system') {
                  return (
                    <div key={msg.id} className="bots-system-notice" role="status">
                      <span>{msg.content}</span>
                      <span className="bot-tabular">{formatShanghaiClockTime(msg.createdAt)}</span>
                    </div>
                  );
                }

                return (
                  <article
                    key={msg.id}
                    className={`bots-msg is-${msg.role}${msg.status === 'error' ? ' is-error' : ''}`}
                  >
                    {msg.role !== 'user' && (
                      <span className="bots-msg-avatar" aria-hidden="true">
                        <BotAvatarIcon avatar={activeBot.avatar} size={15}/>
                      </span>
                    )}
                    <div className="bots-msg-bubble">
                      {msg.attachments && msg.attachments.length > 0 && (
                        <div className="bots-msg-attachments">
                          {msg.attachments.map((att, idx) => (
                            <span key={`${att.name}-${idx}`} className="bots-msg-att-chip">
                              <Paperclip size={11} aria-hidden="true"/>
                              <span>{att.name}</span>
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="bots-msg-content">{msg.content}</div>
                      <div className="bots-msg-meta">
                        <span>{formatRelativeBotTime(msg.createdAt, nowMs)}</span>
                        {msg.status === 'error' && <span>· 未完成</span>}
                        {msg.status === 'cancelled' && <span>· 已停止</span>}
                      </div>
                    </div>
                  </article>
                );
              })}

              {runningChatId === activeChat?.id && (
                <article className="bots-msg is-assistant is-pending" role="status">
                  <span className="bots-msg-avatar" aria-hidden="true">
                    <BotAvatarIcon avatar={activeBot.avatar} size={15}/>
                  </span>
                  <div className="bots-msg-bubble">
                    <div className="bots-msg-content bots-thinking-row">
                      <span className="bots-spinner-ring" aria-hidden="true"/>
                      <span>{runningStatus || '正在思考…'}</span>
                    </div>
                  </div>
                </article>
              )}
              <div ref={messagesEndRef}/>
            </div>
          )}
        </div>

        {/* Bottom Orca-style Rounded Composer */}
        {activeBot && activeChat && (
          <div className="bots-composer-area">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              onChange={e => void handleFileInputChange(e)}
            />

            <div className="bots-composer-box" {...dropHandlers}>
              {/* Pending attachment chips bar */}
              {pendingAttachments.length > 0 && (
                <div className="bots-composer-attachments" aria-label="待发送附件">
                  {pendingAttachments.map((att, idx) => (
                    <span key={`${att.name}-${idx}`} className="bots-att-chip">
                      {att.dataUrl ? (
                        <img src={att.dataUrl} alt={att.name} className="bots-att-thumb"/>
                      ) : (
                        <Paperclip size={12} aria-hidden="true"/>
                      )}
                      <span className="bots-att-name">{att.name}</span>
                      {att.size > 0 && (
                        <span className="bots-att-size bot-tabular">{formatFileSizeShort(att.size)}</span>
                      )}
                      <button
                        type="button"
                        className="bots-att-remove"
                        aria-label={`移除 ${att.name}`}
                        onClick={() =>
                          setPendingAttachments(pendingAttachments.filter((_, i) => i !== idx))
                        }
                      >
                        <X size={11} aria-hidden="true"/>
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <textarea
                ref={composerRef}
                className="bots-composer-input"
                rows={2}
                value={draft}
                disabled={Boolean(runningChatId)}
                onChange={e => setDraft(e.target.value)}
                onKeyDown={handleComposerKeyDown}
                onPaste={handleComposerPaste}
                placeholder="有问题尽管问…（支持粘贴图片或点击 + 添加文件）"
                aria-label={`向 ${activeBot.name} 发送消息`}
              />

              {/* Orca Composer Bottom Controls Row */}
              <div className="bots-composer-bar">
                <div className="bots-composer-left">
                  {/* + Attach button */}
                  <button
                    type="button"
                    className="bots-composer-icon-btn"
                    title="添加附件或图片"
                    aria-label="添加附件或图片"
                    disabled={Boolean(runningChatId)}
                    onClick={() => void handleAttachClick()}
                  >
                    <Plus size={15} aria-hidden="true"/>
                  </button>

                  {/* Shield Permission Mode Picker */}
                  <div className="bots-popover-anchor" data-composer-popover-anchor="">
                    <button
                      type="button"
                      className={`bots-composer-icon-btn${activePermissionMode === 'full-access' ? ' is-warn' : ''}${openPopover === 'permission' ? ' is-active' : ''}`}
                      title={`权限模式：${activePermissionMeta.label}`}
                      aria-label={`权限模式：${activePermissionMeta.label}`}
                      aria-expanded={openPopover === 'permission'}
                      onClick={() =>
                        setOpenPopover(prev => (prev === 'permission' ? null : 'permission'))
                      }
                    >
                      <PermissionModeIcon mode={activePermissionMode} size={15}/>
                    </button>

                    {openPopover === 'permission' && (
                      <div
                        className="bots-composer-popover bots-perm-popover"
                        role="radiogroup"
                        aria-label="选择权限模式"
                      >
                        {PERMISSION_MODE_META.map(item => {
                          const selected = activePermissionMode === item.value;
                          return (
                            <button
                              key={item.value}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              className={`bots-popover-radio${selected ? ' is-active' : ''}${item.value === 'full-access' ? ' is-warn' : ''}`}
                              onClick={() => {
                                setOpenPopover(null);
                                void handleUpdateActiveBot({permissionMode: item.value});
                              }}
                            >
                              <span className="bots-popover-radio-icon">
                                <PermissionModeIcon mode={item.value} size={15}/>
                              </span>
                              <span className="bots-popover-radio-copy">
                                <strong>{item.label}</strong>
                                <span>{item.description}</span>
                              </span>
                              <span className="bots-popover-radio-check">
                                {selected && <Check size={13} aria-hidden="true"/>}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                <div className="bots-composer-right">
                  {/* Combined Model + Dynamic Thinking Options Picker */}
                  <div className="bots-popover-anchor" data-composer-popover-anchor="">
                    <button
                      type="button"
                      className={`bots-model-trigger${openPopover === 'model' ? ' is-active' : ''}`}
                      aria-label={`模型与思考选项：${PROVIDER_META[activeAgent].name} ${modelPillLabel}`}
                      aria-expanded={openPopover === 'model'}
                      onClick={() => {
                        setOpenPopover(prev => {
                          if (prev === 'model') return null;
                          setModelPopoverProvider(activeAgent);
                          setModelSearch('');
                          return 'model';
                        });
                      }}
                    >
                      <ProviderBrandIcon provider={activeAgent} size={14}/>
                      <span className="bots-model-trigger-label">{modelPillLabel}</span>
                      <CaretDown size={12} aria-hidden="true"/>
                    </button>

                    {openPopover === 'model' && (
                      <div
                        className="bots-composer-popover bots-model-popover"
                        role="dialog"
                        aria-label="选择模型与思考选项"
                      >
                        {/* 7-Provider Tabs */}
                        <div className="bots-model-provider-tabs" role="tablist" aria-label="提供商">
                          {BOT_PROVIDER_IDS.map(pid => (
                            <button
                              key={pid}
                              type="button"
                              role="tab"
                              aria-selected={modelPopoverProvider === pid}
                              className={`bots-model-prov-tab${modelPopoverProvider === pid ? ' is-active' : ''}`}
                              onClick={() => {
                                setModelPopoverProvider(pid);
                                setModelSearch('');
                              }}
                            >
                              <ProviderBrandIcon provider={pid} size={13}/>
                              <span>{PROVIDER_META[pid].name}</span>
                            </button>
                          ))}
                        </div>

                        {/* Search filter */}
                        <div className="bots-model-search">
                          <MagnifyingGlass size={13} aria-hidden="true"/>
                          <input
                            type="text"
                            value={modelSearch}
                            placeholder={`搜索 ${PROVIDER_META[modelPopoverProvider].name} 模型…`}
                            onChange={e => setModelSearch(e.target.value)}
                          />
                        </div>

                        {/* Models list */}
                        <div className="bots-model-list" role="listbox" aria-label="模型列表">
                          {popoverModels.length === 0 ? (
                            <p className="bots-model-empty">无匹配模型</p>
                          ) : (
                            popoverModels.map(m => {
                              const selected =
                                activeAgent === modelPopoverProvider && activeModelCap.id === m.id;
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  role="option"
                                  aria-selected={selected}
                                  className={`bots-model-option${selected ? ' is-active' : ''}`}
                                  onClick={() => handleSelectModelFromPopover(modelPopoverProvider, m.id)}
                                >
                                  <span className="bots-model-option-copy">
                                    <strong>{m.label}</strong>
                                    {m.description && <span>{m.description}</span>}
                                  </span>
                                  {selected && <Check size={13} aria-hidden="true"/>}
                                </button>
                              );
                            })
                          )}
                        </div>

                        {/* Dynamic Thinking Option Row (strictly per activeModelCap.thinkingMode) */}
                        {activeAgent === modelPopoverProvider && activeModelCap.thinkingMode === 'effort' && (
                          <div className="bots-model-option-footer">
                            <span className="bots-model-opt-label">思考强度</span>
                            <div className="bots-effort-pills" role="radiogroup" aria-label="思考强度">
                              {activeModelCap.efforts.map(choice => {
                                const selected = activeEffort === choice.value;
                                return (
                                  <button
                                    key={choice.value}
                                    type="button"
                                    role="radio"
                                    aria-checked={selected}
                                    className={`bots-effort-pill${selected ? ' is-active' : ''}`}
                                    onClick={() => void handleUpdateActiveBot({effort: choice.value})}
                                  >
                                    {choice.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {activeAgent === modelPopoverProvider && activeModelCap.thinkingMode === 'boolean' && (
                          <div className="bots-model-option-footer">
                            <span className="bots-model-opt-label">深度思考</span>
                            <label className="bot-switch is-sm">
                              <input
                                type="checkbox"
                                checked={activeThinkingEnabled}
                                aria-label="深度思考"
                                onChange={e => void handleUpdateActiveBot({thinkingEnabled: e.target.checked})}
                              />
                              <span className="bot-switch-track" aria-hidden="true"/>
                            </label>
                          </div>
                        )}

                        {activeAgent === modelPopoverProvider && activeModelCap.thinkingMode === 'builtin' && (
                          <div className="bots-model-option-footer">
                            <span className="bots-model-opt-label">内置深度推理</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* 16x16 SVG Context Usage Ring */}
                  <ContextUsageRing usage={contextUsage}/>

                  {/* Send / Stop Circular Primary Button */}
                  {runningChatId === activeChat.id && !hasDraftOrAttachments ? (
                    <button
                      type="button"
                      className="bots-send-btn is-stop"
                      aria-label="停止生成"
                      title="停止生成"
                      onClick={handleCancelTurn}
                    >
                      <Stop size={13} weight="fill" aria-hidden="true"/>
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="bots-send-btn"
                      aria-label="发送消息"
                      title="发送（Enter）"
                      disabled={!hasDraftOrAttachments || Boolean(runningChatId)}
                      onClick={handleSendComposer}
                    >
                      <ArrowUp size={15} weight="bold" aria-hidden="true"/>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Minimal Sub-composer Footer (Orca NativeChatComposerWorkspace) */}
            <div className="bots-composer-footer">
              <div className="bots-composer-foot-left">
                <span className="bots-foot-meta">
                  <Desktop size={12} aria-hidden="true"/>
                  <span>{desktopState.bridgePresent ? '本机桌面' : '网页只读'}</span>
                </span>
                <span className="bots-foot-meta">
                  <Folder size={12} aria-hidden="true"/>
                  <span>{activeBot.name}</span>
                </span>
              </div>

              <div className="bots-composer-foot-right">
                <div className="bots-popover-anchor" data-composer-popover-anchor="">
                  <button
                    type="button"
                    className={`bots-foot-account-btn${!activeProviderAccount?.loggedIn && desktopState.bridgePresent ? ' is-warn' : ''}`}
                    aria-expanded={openPopover === 'account'}
                    onClick={() => setOpenPopover(prev => (prev === 'account' ? null : 'account'))}
                  >
                    <UserSwitch size={12} aria-hidden="true"/>
                    <span>
                      {PROVIDER_META[activeAgent].name}
                      {activeProviderAccount
                        ? ` · ${activeProviderAccount.email || activeProviderAccount.label}`
                        : ' 账户'}
                    </span>
                    <CaretDown size={11} aria-hidden="true"/>
                  </button>

                  {openPopover === 'account' && (
                    <div
                      className="bots-composer-popover bots-account-popover"
                      role="menu"
                      aria-label={`${PROVIDER_META[activeAgent].name} 快速切换账户`}
                    >
                      <div className="bots-account-popover-head">
                        <span>{PROVIDER_META[activeAgent].name} 账户</span>
                      </div>
                      {activeProviderSummary && activeProviderSummary.accounts.length > 0 ? (
                        activeProviderSummary.accounts.map(acc => (
                          <button
                            key={acc.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={acc.active}
                            className={`bots-account-popover-item${acc.active ? ' is-active' : ''}`}
                            disabled={!desktopState.providerAccountsSupported}
                            onClick={() => {
                              setOpenPopover(null);
                              void botDesktopClient.selectProviderAccount({
                                provider: activeAgent,
                                accountId: acc.id,
                              });
                            }}
                          >
                            <span className="bots-account-popover-copy">
                              <strong>
                                {acc.kind === 'system' ? '系统默认' : acc.label}
                                {acc.paused ? '（已暂停）' : ''}
                              </strong>
                              <span>{acc.email || acc.maskedKey || (acc.loggedIn ? '已就绪' : '未登录')}</span>
                            </span>
                            {acc.active && <Check size={13} aria-hidden="true"/>}
                          </button>
                        ))
                      ) : (
                        <p className="bots-account-popover-empty">
                          {desktopState.bridgePresent
                            ? `尚未添加 ${PROVIDER_META[activeAgent].name} 账户`
                            : '请在电脑桌面端切换或登录账户'}
                        </p>
                      )}
                      <div className="bots-account-popover-foot">
                        <Link
                          className="bots-foot-link"
                          to="/settings?section=ai-accounts"
                          onClick={() => setOpenPopover(null)}
                        >
                          管理全部 AI 提供商账号 →
                        </Link>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Right Pane */}
      {layoutMode === 'three-pane' && (
        <aside className="bots-pane bots-pane-right" aria-label="Bot 主页与设置">
          {rightPaneContent}
        </aside>
      )}

      {/* Drawers on narrower viewports */}
      {layoutMode !== 'three-pane' && drawer !== 'none' && (
        <>
          <div className="bots-drawer-scrim" aria-hidden="true" onClick={() => closeDrawer(true)}/>
          <aside
            className={`bots-drawer is-${drawer}`}
            role="dialog"
            aria-label={drawer === 'left' ? 'Bots 列表' : 'Bot 主页与设置'}
          >
            <div className="bots-drawer-head">
              <strong>{drawer === 'left' ? 'Bots' : activeBot?.name || '设置'}</strong>
              <button type="button" className="icon-btn" aria-label="关闭抽屉" onClick={() => closeDrawer(true)}>
                <X size={15} aria-hidden="true"/>
              </button>
            </div>
            <div className="bots-drawer-body">
              {drawer === 'left' ? leftPaneContent : rightPaneContent}
            </div>
          </aside>
        </>
      )}

      {/* Modal: Automation Run Detail ("打开运行") */}
      {inspectingResult && (
        <Modal
          title={`${inspectingResult.automationName} · 运行详情`}
          onClose={() => setInspectingResult(null)}
        >
          <div className="bots-run-detail-modal">
            <div className="bots-run-detail-meta">
              <span>{automationTriggerLabel(inspectingResult.trigger)}</span>
              <span>·</span>
              <span>{automationOutcomeLabel(inspectingResult.outcome)}</span>
              <span>·</span>
              <span className="bot-tabular">{formatShanghaiClockTime(inspectingResult.at)}</span>
            </div>
            <div className="bots-run-detail-body">{inspectingResult.result}</div>
            {inspectingResult.stats && (
              <div className="bots-auto-result-stats bot-tabular">
                <span>扫描单聊 {inspectingResult.stats.totalThreads}</span>
                <span>匹配客户 {inspectingResult.stats.matchedCustomers}</span>
                <span>新入库 {inspectingResult.stats.createdCustomers}</span>
                {typeof inspectingResult.stats.suggestionCount === 'number' && (
                  <span>提炼建议 {inspectingResult.stats.suggestionCount}</span>
                )}
              </div>
            )}
            <div className="modal-actions">
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setInspectingResult(null);
                  setRightTab('home');
                  if (layoutMode !== 'three-pane') setDrawer('right');
                  requestAnimationFrame(() =>
                    itemsSectionRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'}),
                  );
                }}
              >
                定位到右侧事项
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => setInspectingResult(null)}
              >
                关闭
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal: Create New Bot */}
      {newBotOpen && (
        <Modal title="新建 Bot" onClose={() => setNewBotOpen(false)}>
          <div className="bot-api-form">
            <div className="bots-avatar-picker" role="radiogroup" aria-label="选择图标">
              {BOT_AVATAR_OPTIONS.map(opt => (
                <button
                  key={opt.key}
                  type="button"
                  role="radio"
                  aria-checked={newBotAvatar === opt.key}
                  aria-label={opt.label}
                  title={opt.label}
                  className={`bots-avatar-opt${newBotAvatar === opt.key ? ' is-active' : ''}`}
                  onClick={() => setNewBotAvatar(opt.key)}
                >
                  <BotAvatarIcon avatar={opt.key} size={16}/>
                </button>
              ))}
            </div>

            <label className="form-field">
              <span>名称</span>
              <input
                type="text"
                maxLength={60}
                value={newBotName}
                onChange={e => setNewBotName(e.target.value)}
                placeholder="例如：跟单助手 / 英语报价顾问"
                autoFocus
              />
            </label>

            <label className="form-field">
              <span>一句话说明（可选）</span>
              <input
                type="text"
                maxLength={240}
                value={newBotDesc}
                onChange={e => setNewBotDesc(e.target.value)}
                placeholder="这个 Bot 擅长做什么"
              />
            </label>

            <label className="form-field">
              <span>灵魂设定（SOUL.md，可选）</span>
              <textarea
                rows={4}
                value={newBotSoul}
                onChange={e => setNewBotSoul(e.target.value)}
                placeholder="例如：你是一位资深外贸跟单专家，回答简洁实用，遇到价格与交期会提醒核对成本…"
              />
            </label>

            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setNewBotOpen(false)}>取消</button>
              <button
                type="button"
                className="btn primary"
                disabled={creatingBot || !newBotName.trim()}
                onClick={() => void handleCreateBot()}
              >
                {creatingBot ? '创建中…' : '创建 Bot'}
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Modal: Create / Edit Automation */}
      {autoModalOpen && (
        <Modal
          title={editingAuto ? '编辑自动化' : '新建自动化'}
          onClose={() => setAutoModalOpen(false)}
        >
          <div className="bot-api-form">
            <label className="form-field">
              <span>任务名称</span>
              <input
                type="text"
                maxLength={80}
                value={autoName}
                onChange={e => setAutoName(e.target.value)}
                placeholder="例如：每日跟进总结 / 整理记忆"
                autoFocus
              />
            </label>

            <div className="form-grid two">
              <label className="form-field">
                <span>触发方式</span>
                <select
                  value={isCustomPromptAuto ? 'manual' : autoSchedule}
                  onChange={e => setAutoSchedule(e.target.value === 'manual' ? 'manual' : 'daily')}
                >
                  {!isCustomPromptAuto && <option value="daily">每天定时</option>}
                  <option value="manual">仅手动运行</option>
                </select>
              </label>

              {!isCustomPromptAuto && autoSchedule === 'daily' && (
                <label className="form-field">
                  <span>执行时间</span>
                  <input
                    type="time"
                    value={autoTime}
                    onChange={e => setAutoTime(e.target.value)}
                  />
                </label>
              )}
            </div>

            <label className="form-field">
              <span>执行指令</span>
              <textarea
                rows={4}
                value={autoPrompt}
                onChange={e => setAutoPrompt(e.target.value)}
                placeholder="告诉 Bot 每次触发时要完成什么任务…"
              />
            </label>

            <label className="bot-check-row">
              <input
                type="checkbox"
                checked={autoEnabled}
                onChange={e => setAutoEnabled(e.target.checked)}
              />
              <span>启用该自动化</span>
            </label>

            <div className="modal-actions">
              {editingAuto && (
                <button
                  type="button"
                  className="btn quiet is-danger-text"
                  disabled={savingAuto}
                  onClick={() => void handleDeleteAutomation(editingAuto)}
                >
                  <Trash size={14} aria-hidden="true"/>
                  <span>删除</span>
                </button>
              )}
              <button type="button" className="btn" onClick={() => setAutoModalOpen(false)}>取消</button>
              <button
                type="button"
                className="btn primary"
                disabled={savingAuto || !autoName.trim()}
                onClick={() => void handleSaveAutomation()}
              >
                {savingAuto ? '保存中…' : '保存'}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
