import {normalizeChatPlatform, type ChatPlatform} from '../chat-types.ts';
import {documentSections, orderSection} from '../orders/disclosure.ts';
import {
  resolveTradeGuideSection,
  type TradeGuideSectionId,
} from '../trade-guide/manifest.ts';

export type PrimarySection = 'overview' | 'chat' | 'prospecting' | 'customers' | 'orders' | 'bots' | 'library' | 'trade-guide' | 'settings';
export type ExpandableGroupId = 'chat' | 'prospecting' | 'customers' | 'orders' | 'library' | 'settings';
export type NavSectionZone = 'primary' | 'tools';
export type SettingsSectionId =
  | 'companies'
  | 'members'
  | 'ai-accounts'
  | 'ai-mcp'
  | 'desktop';

export interface ChatPlatformItem {
  id: ChatPlatform;
  label: string;
}

export interface PrimaryNavItem {
  id: PrimarySection;
  to: string;
  label: string;
  zone: NavSectionZone;
}

export interface SettingsSectionItem {
  id: SettingsSectionId;
  label: string;
}

export interface SubnavLinkItem {
  to: string;
  label: string;
}

export const SIDEBAR_WIDTH = 216;
export const SIDEBAR_COLLAPSED_WIDTH = 54;
export const POPOVER_VIEWPORT_MARGIN = 12;
export const SIDEBAR_COLLAPSED_KEY = 'trade-kit-sidebar-collapsed-v1';
export const SIDEBAR_GROUPS_KEY = 'trade-kit-sidebar-groups-v1';

export const expandableGroupIds: readonly ExpandableGroupId[] = ['chat', 'prospecting', 'customers', 'orders', 'library', 'settings'];

export const chatPlatformItems: readonly ChatPlatformItem[] = [
  {id: 'whatsapp', label: 'WhatsApp'},
  {id: 'zalo', label: 'Zalo'},
  {id: 'meta', label: 'Meta Business'},
];

export const prospectingSubnavItems: readonly SubnavLinkItem[] = [
  {to: '/prospecting', label: '获客概览'},
  {to: '/prospecting/leads', label: '搜客'},
  {to: '/prospecting/flow', label: '自动流获客'},
  {to: '/prospecting/list', label: '搜客清单'},
  {to: '/prospecting/followups', label: '线索跟进'},
];

export const customerSubnavItems: readonly SubnavLinkItem[] = [
  {to: '/customers', label: '客户列表'},
  {to: '/itineraries', label: '行程与纪要'},
];

export const orderSubnavItems: readonly SubnavLinkItem[] = [
  {to: '/records', label: '全部订单'},
  {to: '/orders/new', label: '新建订单'},
  {to: '/orders/templates', label: '模板管理'},
];

export const librarySubnavItems: readonly SubnavLinkItem[] = [
  {to: '/library', label: '产品库'},
  {to: '/glossary', label: '术语和译法'},
  {to: '/knowledge', label: '企业知识库'},
];

export function visibleLibrarySubnavItems(): SubnavLinkItem[] {
  return [...librarySubnavItems];
}

function normalizePath(pathname: string): string {
  const clean = pathname.split(/[?#]/)[0].replace(/\/+$/, '');
  return clean || '/';
}

function matchesPrefix(path: string, prefix: string): boolean {
  const lower = path.toLowerCase();
  return lower === prefix || lower.startsWith(`${prefix}/`);
}

export function isExpandableGroup(id: PrimarySection): id is ExpandableGroupId {
  return (expandableGroupIds as readonly string[]).includes(id);
}

export function activePrimarySection(pathname: string): PrimarySection {
  const path = normalizePath(pathname);
  if (path === '/' || matchesPrefix(path, '/overview')) return 'overview';
  if (matchesPrefix(path, '/chat')) return 'chat';
  if (matchesPrefix(path, '/prospecting')) return 'prospecting';
  if (matchesPrefix(path, '/customers') || matchesPrefix(path, '/itineraries')) return 'customers';
  if (matchesPrefix(path, '/records') || matchesPrefix(path, '/orders')) return 'orders';
  if (matchesPrefix(path, '/bots')) return 'bots';
  if (matchesPrefix(path, '/library') || matchesPrefix(path, '/glossary') || matchesPrefix(path, '/knowledge')) return 'library';
  if (matchesPrefix(path, '/trade-guide')) return 'trade-guide';
  if (matchesPrefix(path, '/settings')) return 'settings';
  return 'overview';
}

export function activeTradeGuideSection(pathname: string): TradeGuideSectionId | null {
  const path = normalizePath(pathname);
  if (!matchesPrefix(path, '/trade-guide')) return null;
  const segment = path.slice('/trade-guide'.length).replace(/^\/+/, '').split('/')[0] ?? '';
  return resolveTradeGuideSection(segment);
}

export function activeProspectingSubnav(pathname: string, search = ''): string | null {
  const path = normalizePath(pathname).toLowerCase();
  if (!matchesPrefix(path, '/prospecting')) return null;
  const rest = path.slice('/prospecting'.length).replace(/^\/+/, '').split('/')[0] ?? '';
  if (rest === 'leads') return '/prospecting/leads';
  if (rest === 'flow') return '/prospecting/flow';
  if (rest === 'list' || rest === 'dossier') return '/prospecting/list';
  if (rest === 'followups') return '/prospecting/followups';
  if (rest === 'research' || rest === 'outreach') return null;
  const tab = new URLSearchParams(search).get('tab')?.toLowerCase() ?? '';
  if (tab === 'leads') return '/prospecting/leads';
  if (tab === 'flow') return '/prospecting/flow';
  if (tab === 'list' || tab === 'dossier') return '/prospecting/list';
  if (tab === 'followups') return '/prospecting/followups';
  if (tab === 'research' || tab === 'outreach') return null;
  return '/prospecting';
}

export function primaryNavItems({
  phase2Enabled,
  phase3Enabled,
  openAccess = false,
  hasSettings = true,
}: {
  phase2Enabled: boolean;
  phase3Enabled: boolean;
  openAccess?: boolean;
  hasSettings?: boolean;
}): PrimaryNavItem[] {
  return [
    {id: 'overview', to: '/', label: '概览', zone: 'primary'},
    {id: 'chat', to: '/chat', label: '聊天', zone: 'primary'},
    ...(!openAccess ? [{id: 'prospecting' as const, to: '/prospecting', label: '获客', zone: 'primary' as const}] : []),
    ...(phase3Enabled ? [{id: 'customers' as const, to: '/customers', label: '客户', zone: 'primary' as const}] : []),
    {id: 'orders', to: '/records', label: '订单', zone: 'primary'},
    ...(!openAccess ? [{id: 'bots' as const, to: '/bots', label: 'Bots', zone: 'tools' as const}] : []),
    ...(phase2Enabled ? [{id: 'library' as const, to: '/library', label: '资料库', zone: 'tools' as const}] : []),
    ...(!openAccess ? [{id: 'trade-guide' as const, to: '/trade-guide', label: '外贸知识库', zone: 'tools' as const}] : []),
    ...(hasSettings ? [{id: 'settings' as const, to: '/settings', label: '设置', zone: 'tools' as const}] : []),
  ];
}

export function isOrderLinkedSectionActive(pathname: string, orderId: string, section: string): boolean {
  if (!orderId) return false;
  const path = normalizePath(pathname);
  const match = path.match(/^\/orders\/([^/]+)(?:\/([^/]+))?$/i);
  if (!match || match[1] !== orderId) return false;
  if (match[2]?.toLowerCase() === 'history') return false;
  return orderSection(match[2]) === section.toLowerCase();
}

export function shouldAutoExpandOrderDocs(pathname: string, orderId: string, search = ''): boolean {
  if (!orderId) return false;
  const path = normalizePath(pathname);
  const match = path.match(/^\/orders\/([^/]+)(?:\/([^/]+))?$/i);
  if (!match || match[1] !== orderId) return false;
  const segment = match[2]?.toLowerCase() ?? '';
  if (documentSections.some(([key]) => key === segment)) return true;
  if (segment === 'preview') {
    const doc = new URLSearchParams(search).get('doc')?.toLowerCase() ?? '';
    return documentSections.some(([key]) => key === doc);
  }
  return false;
}

export function resolveChatPlatform(raw: string | null | undefined): ChatPlatform {
  return normalizeChatPlatform(raw);
}

export function chatPlatformPath(platform: ChatPlatform): string {
  return `/chat?platform=${platform}`;
}

export function settingsSections({
  isAdmin,
  openAccess,
  standalone = false,
  desktop = false,
}: {
  isAdmin: boolean;
  openAccess: boolean;
  standalone?: boolean;
  desktop?: boolean;
}): SettingsSectionItem[] {
  const aiSections: SettingsSectionItem[] = openAccess
    ? []
    : [
        {id: 'ai-accounts', label: 'AI 提供商账号'},
        {id: 'ai-mcp', label: 'MCP 服务器'},
        ...(desktop ? [{id: 'desktop' as const, label: '桌面与托盘'}] : []),
      ];
  if (!isAdmin) {
    return aiSections;
  }
  return [
    {id: 'companies', label: '公司资料'},
    ...(openAccess || standalone ? [] : [{id: 'members' as const, label: '成员'}]),
    ...aiSections,
  ];
}

export function resolveSettingsSection(
  raw: string | null | undefined,
  options: {isAdmin: boolean; openAccess: boolean; standalone?: boolean; desktop?: boolean},
): SettingsSectionId | null {
  const allowed = settingsSections(options);
  if (!allowed.length) return null;
  const normalized =
    raw === 'ai-personal' || raw === 'translation' || raw === 'ai-orchestration'
      ? 'ai-accounts'
      : raw;
  return allowed.find(item => item.id === normalized)?.id ?? allowed[0].id;
}

export function settingsPath(section: SettingsSectionId): string {
  return `/settings?section=${section}`;
}

export function readSidebarCollapsed(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    return target?.getItem(SIDEBAR_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveSidebarCollapsed(collapsed: boolean, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    /* localStorage may be unavailable */
  }
}

export function readExpandedGroups(
  initialActive: PrimarySection,
  storage?: Pick<Storage, 'getItem'> | null,
): ExpandableGroupId[] {
  const fallback: ExpandableGroupId[] = isExpandableGroup(initialActive) ? [initialActive] : [];
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const raw = target?.getItem(SIDEBAR_GROUPS_KEY);
    if (raw == null) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return fallback;
    const valid = new Set<ExpandableGroupId>();
    for (const item of parsed) {
      if (typeof item === 'string' && isExpandableGroup(item as PrimarySection)) {
        valid.add(item as ExpandableGroupId);
      }
    }
    if (isExpandableGroup(initialActive)) valid.add(initialActive);
    return expandableGroupIds.filter(id => valid.has(id));
  } catch {
    return fallback;
  }
}

export function saveExpandedGroups(
  groups: readonly ExpandableGroupId[],
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem(SIDEBAR_GROUPS_KEY, JSON.stringify(groups));
  } catch {
    /* localStorage may be unavailable */
  }
}

export function toggleExpandedGroup(
  groups: readonly ExpandableGroupId[],
  target: ExpandableGroupId,
): ExpandableGroupId[] {
  const next = new Set(groups);
  if (next.has(target)) next.delete(target);
  else next.add(target);
  return expandableGroupIds.filter(id => next.has(id));
}

export function ensureGroupExpanded(
  groups: readonly ExpandableGroupId[],
  active: PrimarySection,
): ExpandableGroupId[] {
  if (!isExpandableGroup(active) || groups.includes(active)) return [...groups];
  const next = new Set(groups);
  next.add(active);
  return expandableGroupIds.filter(id => next.has(id));
}

export function syncExpandedGroupsOnRouteChange(
  groups: readonly ExpandableGroupId[],
  prev: {activePrimary: PrimarySection; orderId?: string},
  next: {activePrimary: PrimarySection; orderId?: string},
): ExpandableGroupId[] {
  if (next.activePrimary !== prev.activePrimary) {
    return ensureGroupExpanded(groups, next.activePrimary);
  }
  if (next.orderId && next.orderId !== prev.orderId) {
    return ensureGroupExpanded(groups, 'orders');
  }
  return [...groups];
}

export function clampPopoverLayout({
  anchorTop,
  viewportHeight,
  contentHeight,
  minTop = POPOVER_VIEWPORT_MARGIN,
}: {
  anchorTop: number;
  viewportHeight: number;
  contentHeight: number;
  minTop?: number;
}): {top: number; maxHeight: number} {
  const safeViewport = Math.max(120, Math.floor(viewportHeight));
  const topFloor = Math.max(POPOVER_VIEWPORT_MARGIN, Math.round(minTop));
  const availableTotal = Math.max(96, safeViewport - topFloor - POPOVER_VIEWPORT_MARGIN);
  const effectiveHeight = Math.min(Math.max(96, Math.ceil(contentHeight)), availableTotal);
  const maxTop = Math.max(
    topFloor,
    safeViewport - POPOVER_VIEWPORT_MARGIN - effectiveHeight,
  );
  const top = Math.min(Math.max(topFloor, Math.round(anchorTop)), maxTop);
  const maxHeight = Math.max(96, safeViewport - top - POPOVER_VIEWPORT_MARGIN);
  return {top, maxHeight};
}

export function isAutoCollapsedRailRoute(pathname: string): boolean {
  return activePrimarySection(pathname) === 'trade-guide';
}

export function effectiveSidebarCollapsed({
  pathname,
  userCollapsed,
  routeOverride = null,
}: {
  pathname: string;
  userCollapsed: boolean;
  routeOverride?: boolean | null;
}): boolean {
  if (isAutoCollapsedRailRoute(pathname)) {
    return routeOverride ?? true;
  }
  return userCollapsed;
}

export function shellOffsetPx({
  hasSidebar,
  sidebarCollapsed,
}: {
  hasSidebar: boolean;
  sidebarCollapsed: boolean;
}): number {
  if (!hasSidebar) return 0;
  return sidebarCollapsed ? SIDEBAR_COLLAPSED_WIDTH : SIDEBAR_WIDTH;
}
